import admin from "firebase-admin";
import fs from "node:fs";
import path from "node:path";
const sa=JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON||"{}");
if(!sa.project_id||!process.env.MY_API_KEY)throw new Error("Missing FIREBASE_SERVICE_ACCOUNT_JSON or MY_API_KEY secret.");
if(sa.project_id!=="mentorloop-55a37")throw new Error("Firebase service account project mismatch: expected mentorloop-55a37 but received "+String(sa.project_id||"missing"));
admin.initializeApp({credential:admin.credential.cert(sa)});
console.log("Connected Firebase project:",sa.project_id);
const db=admin.firestore(), AI="https://raujzsawwpmixwlcgcgs.supabase.co/functions/v1/public-ai-api";
const slug=s=>String(s||"student-question").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,65)||"student-question";
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function extractModelText(value,depth=0){
 if(depth>6||value==null)return "";
 if(typeof value==="string")return value;
 if(Array.isArray(value))return value.map(x=>extractModelText(x,depth+1)).filter(Boolean).join("\n");
 if(typeof value!=="object")return "";
 for(const key of ["response","content","text","output_text","message"]){
  const found=extractModelText(value[key],depth+1);if(found)return found;
 }
 const choice=value.choices?.[0];
 if(choice){const found=extractModelText(choice.message?.content??choice.text,depth+1);if(found)return found;}
 if(value.output){const found=extractModelText(value.output,depth+1);if(found)return found;}
 return "";
}
async function check(kind,q,a=""){
 const prompt=["You are MentorLoop EDU's educational quality reviewer. Approve only genuine school-learning questions and accurate, relevant, respectful answers. Reject spam, ads, personal information, bullying, unsafe instructions, nonsense, irrelevant content, and misleading/unsupported answers. If uncertain, reject.","Return ONLY a JSON object with boolean approved and short reason. Do not use Markdown fences. Do not answer the question.","Type: "+kind,"Question: "+q,"Answer: "+a].join("\n");
 const r=await fetch(AI,{method:"POST",headers:{Authorization:"Bearer "+process.env.MY_API_KEY,"Content-Type":"application/json"},body:JSON.stringify({messages:[{role:"user",content:prompt}]})});
 if(!r.ok)throw new Error("AI HTTP "+r.status+": "+(await r.text()).slice(0,200));
 const body=await r.text();
 let payload;try{payload=JSON.parse(body);}catch{payload=body;}
 // Some compatible endpoints return the review object directly.
 if(payload&&typeof payload==="object"&&!Array.isArray(payload)&&typeof payload.approved==="boolean"){
  return {approved:payload.approved,reason:String(payload.reason||"").slice(0,250)};
 }
 const raw=extractModelText(payload).trim();
 if(!raw)throw new Error("AI response contained no text. Response preview: "+body.slice(0,250));
 // Accept plain JSON, fenced JSON, or a short preface followed by one JSON object.
 const cleaned=raw.replace(/^﻿/,"").replace(/^```(?:json)?\s*/i,"").replace(/\s*```\s*$/,"").trim();
 const first=cleaned.indexOf("{"),last=cleaned.lastIndexOf("}");
 if(first<0||last<first)throw new Error("AI response did not contain a JSON object: "+raw.slice(0,250));
 let result;
 try{result=JSON.parse(cleaned.slice(first,last+1));}
 catch(e){throw new Error("Could not parse AI review JSON: "+e.message+"; response preview: "+raw.slice(0,250));}
 if(typeof result.approved!=="boolean")throw new Error("AI review JSON is missing boolean 'approved'.");
 return {approved:result.approved,reason:String(result.reason||"").slice(0,250)};
}
function html(q,s){
 const title=esc(q.subject||q.question.slice(0,80)),url="https://armaanshashvat2014-dot.github.io/MentorLoop-EDU/questions/"+s+"/";
 const answers=(q.answers||[]).map((a,i)=>'<article class="answer"><h2>Answer '+(i+1)+'</h2><p>'+esc(a.text).replace(/\n/g,"<br>")+'</p><small>Shared by a MentorLoop learner · '+esc(a.date||"")+'</small></article>').join("");
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+' | MentorLoop EDU</title><meta name="description" content="'+esc(q.question.slice(0,155))+'"><meta name="robots" content="index,follow"><link rel="canonical" href="'+url+'"><meta property="og:title" content="'+title+' | MentorLoop EDU"><style>body{margin:0;background:#080b18;color:#f7f8ff;font:16px/1.7 system-ui}.wrap{max-width:850px;margin:55px auto;padding:24px}a{color:#a99aff}.card,.answer{background:#151b31;border:1px solid #303954;border-radius:18px;padding:24px;margin:18px 0}h1{font-size:clamp(28px,5vw,42px)}p{color:#d8dced}small{color:#9ba6c5}</style></head><body><main class="wrap"><a href="../../questions.html">← All questions</a><p>🎓 MentorLoop EDU · Student Q&A</p><section class="card"><h1>'+title+'</h1><p>'+esc(q.question).replace(/\n/g,"<br>")+'</p><small>Reviewed by MentorLoop AI</small></section><h2>Community answers</h2>'+(answers||"<p>No approved answers yet.</p>")+'</main></body></html>';
}
async function awardAnswerPoints(answerId,authorPublicId){
 if(!authorPublicId)return false;
 const leaderboardRef=db.collection("leaderboard").doc(authorPublicId);
 const ledgerRef=db.collection("pointTransactions").doc("answer-"+answerId);
 return db.runTransaction(async tx=>{
  const ledger=await tx.get(ledgerRef);
  if(ledger.exists)return false;
  const profile=await tx.get(leaderboardRef);
  if(profile.exists){
   const current=Number(profile.data().points||0);
   tx.update(leaderboardRef,{points:current+5});
  }else{
   tx.set(leaderboardRef,{publicId:authorPublicId,name:"MentorLoop learner",points:5,banned:false});
  }
  tx.create(ledgerRef,{answerId,publicId:authorPublicId,points:5,reason:"approved_answer",createdAt:admin.firestore.FieldValue.serverTimestamp()});
  return true;
 });
}
async function main(){
 const questionSnapshot=await db.collection("pendingQuestions").limit(100).get();
 const questionStatuses={}; for(const d of questionSnapshot.docs){const status=String(d.data().status||"(missing)");questionStatuses[status]=(questionStatuses[status]||0)+1;}
 console.log("pendingQuestions diagnostic:",JSON.stringify({documents:questionSnapshot.size,statuses:questionStatuses}));
 const qs=await db.collection("pendingQuestions").where("status","==","pending").limit(40).get();
 for(const d of qs.docs){const q=d.data();try{const v=await check("question",q.question||"");if(!v.approved){await d.ref.update({status:"rejected",reviewReason:v.reason,reviewedAt:admin.firestore.FieldValue.serverTimestamp()});continue;}const s=slug(q.subject||q.question)+"-"+d.id.slice(0,6);const pubRef=db.collection("publishedQuestions").doc(d.id),existing=await pubRef.get();if(!existing.exists)await pubRef.set({question:q.question,subject:q.subject||"Student question",slug:s,authorPublicId:q.authorPublicId||"Learner",answers:[],status:"published",createdAt:q.createdAt||admin.firestore.FieldValue.serverTimestamp()});await d.ref.update({status:"published",slug:s,reviewedAt:admin.firestore.FieldValue.serverTimestamp()});}catch(e){console.error("Question review failed",d.id,e.message);}}
 const answerSnapshot=await db.collection("pendingAnswers").limit(100).get();
 const answerStatuses={}; for(const d of answerSnapshot.docs){const status=String(d.data().status||"(missing)");answerStatuses[status]=(answerStatuses[status]||0)+1;}
 console.log("pendingAnswers diagnostic:",JSON.stringify({documents:answerSnapshot.size,statuses:answerStatuses}));
 const ans=await db.collection("pendingAnswers").where("status","==","pending").limit(60).get();
 for(const d of ans.docs){const a=d.data();try{const ref=db.collection("publishedQuestions").doc(a.questionId),snap=await ref.get();if(!snap.exists){await d.ref.update({status:"waiting_for_question"});continue;}const q=snap.data(),v=await check("answer",q.question,a.answer||"");if(!v.approved){await d.ref.update({status:"rejected",reviewReason:v.reason,reviewedAt:admin.firestore.FieldValue.serverTimestamp()});continue;}const answers=Array.isArray(q.answers)?q.answers:[];const isNewAnswer=!answers.some(x=>x.sourceAnswerId===d.id);if(isNewAnswer){answers.push({text:a.answer,authorPublicId:a.authorPublicId||"Learner",date:new Date().toISOString().slice(0,10),sourceAnswerId:d.id});await ref.update({answers,updatedAt:admin.firestore.FieldValue.serverTimestamp()});}if(a.authorPublicId&&a.authorPublicId!==q.authorPublicId){const awarded=await awardAnswerPoints(d.id,a.authorPublicId);if(awarded){const rewardId="points-answer-"+d.id;await db.collection("notifications").doc(rewardId).set({recipientPublicId:a.authorPublicId,type:"points_awarded",points:5,questionId:a.questionId,questionTitle:q.subject||q.question.slice(0,90),message:"You earned 5 points for an AI-approved answer!",createdAt:admin.firestore.FieldValue.serverTimestamp(),read:false},{merge:true});}}if(q.authorPublicId&&q.authorPublicId!==a.authorPublicId){const notificationId="answer-"+d.id;await db.collection("notifications").doc(notificationId).set({recipientPublicId:q.authorPublicId,type:"answer_received",questionId:a.questionId,questionTitle:q.subject||q.question.slice(0,90),questionSlug:q.slug||"",answerPreview:String(a.answer||"").slice(0,180),createdAt:admin.firestore.FieldValue.serverTimestamp(),read:false},{merge:true});}await d.ref.update({status:"published",reviewedAt:admin.firestore.FieldValue.serverTimestamp()});}catch(e){console.error("Answer review failed",d.id,e.message);}}
 const docs=await db.collection("publishedQuestions").where("status","==","published").get(),index=[],urls=[];
 for(const d of docs.docs){const q=d.data(),s=q.slug||slug(q.subject||q.question)+"-"+d.id.slice(0,6),url="https://armaanshashvat2014-dot.github.io/MentorLoop-EDU/questions/"+s+"/";fs.mkdirSync(path.join("questions",s),{recursive:true});fs.writeFileSync(path.join("questions",s,"index.html"),html(q,s));index.push({id:d.id,title:q.subject||q.question.slice(0,90),question:q.question,url,answerCount:(q.answers||[]).length});urls.push("<url><loc>"+url+"</loc><changefreq>weekly</changefreq><priority>0.7</priority></url>");}
 fs.mkdirSync("data",{recursive:true});fs.writeFileSync("data/questions-index.json",JSON.stringify(index,null,2));
 const old=fs.existsSync("sitemap.xml")?fs.readFileSync("sitemap.xml","utf8"):"",staticUrls=[...old.matchAll(/<url>[\s\S]*?<\/url>/g)].map(m=>m[0]).filter(x=>!x.includes("/questions/"));
 fs.writeFileSync("sitemap.xml",'<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'+staticUrls.join("\n")+"\n"+urls.join("\n")+"\n</urlset>\n");
 console.log("Reviewed "+qs.size+" questions and "+ans.size+" answers; pages: "+index.length);
}
main().catch(e=>{console.error(e);process.exit(1);});
