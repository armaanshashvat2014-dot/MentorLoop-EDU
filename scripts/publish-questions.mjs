import admin from "firebase-admin";
import fs from "node:fs";
import path from "node:path";
const sa=JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON||"{}");
if(!sa.project_id)throw new Error("Missing FIREBASE_SERVICE_ACCOUNT_JSON secret.");
if(sa.project_id!=="mentorloop-55a37")throw new Error("Firebase service account project mismatch: expected mentorloop-55a37 but received "+String(sa.project_id||"missing"));
admin.initializeApp({credential:admin.credential.cert(sa)});
console.log("Connected Firebase project:",sa.project_id);
const db=admin.firestore();
const slug=s=>String(s||"student-question").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,65)||"student-question";
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function html(q,s){
 const title=esc(q.subject||q.question.slice(0,80)),url="https://armaanshashvat2014-dot.github.io/MentorLoop-EDU/questions/"+s+"/";
 const answers=(q.answers||[]).map((a,i)=>'<article class="answer"><h2>Answer '+(i+1)+'</h2><p>'+esc(a.text).replace(/\n/g,"<br>")+'</p><small>Posted by - '+esc(a.authorPublicId||"Unknown")+(a.date?' · '+esc(a.date):"")+'</small></article>').join("");
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+' | MentorLoop EDU</title><meta name="description" content="'+esc(q.question.slice(0,155))+'"><meta name="robots" content="index,follow"><link rel="canonical" href="'+url+'"><meta property="og:title" content="'+title+' | MentorLoop EDU"><style>body{margin:0;background:#080b18;color:#f7f8ff;font:16px/1.7 system-ui}.wrap{max-width:850px;margin:55px auto;padding:24px}a{color:#a99aff}.card,.answer{background:#151b31;border:1px solid #303954;border-radius:18px;padding:24px;margin:18px 0}h1{font-size:clamp(28px,5vw,42px)}p{color:#d8dced}small{color:#9ba6c5}</style></head><body><main class="wrap"><a href="../../questions.html">← All questions</a><p>🎓 MentorLoop EDU · Student Q&A</p><section class="card"><h1>'+title+'</h1><p>'+esc(q.question).replace(/\n/g,"<br>")+'</p><small>Shared by the MentorLoop student community</small></section><h2>Community answers</h2>'+(answers||"<p>No approved answers yet.</p>")+'</main></body></html>';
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
  tx.create(ledgerRef,{answerId,publicId:authorPublicId,points:5,reason:"community_answer",createdAt:admin.firestore.FieldValue.serverTimestamp()});
  return true;
 });
}
async function main(){
 const questionSnapshot=await db.collection("pendingQuestions").limit(100).get();
 const questionStatuses={}; for(const d of questionSnapshot.docs){const status=String(d.data().status||"(missing)");questionStatuses[status]=(questionStatuses[status]||0)+1;}
 console.log("pendingQuestions diagnostic:",JSON.stringify({documents:questionSnapshot.size,statuses:questionStatuses}));
 const qs=await db.collection("pendingQuestions").where("status","==","pending").limit(40).get();
 for(const d of qs.docs){
  const q=d.data();
  try{
   const question=String(q.question||"").trim(),subject=String(q.subject||"Student question").trim();
   if(!question||question.length>2000||subject.length>100){
    await d.ref.update({status:"rejected",publishReason:"Invalid submission length",publishedAt:admin.firestore.FieldValue.serverTimestamp()});
    continue;
   }
   const s=slug(subject||question)+"-"+d.id.slice(0,6),pubRef=db.collection("publishedQuestions").doc(d.id),existing=await pubRef.get();
   if(!existing.exists)await pubRef.set({question,subject,slug:s,authorPublicId:q.authorPublicId||"Learner",answers:[],status:"published",createdAt:q.createdAt||admin.firestore.FieldValue.serverTimestamp(),publishedAt:admin.firestore.FieldValue.serverTimestamp()});
   await d.ref.update({status:"published",slug:s,publishedAt:admin.firestore.FieldValue.serverTimestamp()});
  }catch(e){console.error("Question publishing failed",d.id,e.message);}
 }
 const answerSnapshot=await db.collection("pendingAnswers").limit(100).get();
 const answerStatuses={}; for(const d of answerSnapshot.docs){const status=String(d.data().status||"(missing)");answerStatuses[status]=(answerStatuses[status]||0)+1;}
 console.log("pendingAnswers diagnostic:",JSON.stringify({documents:answerSnapshot.size,statuses:answerStatuses}));
 const ans=await db.collection("pendingAnswers").where("status","==","pending").limit(60).get();
 for(const d of ans.docs){
  const a=d.data();
  try{
   const answer=String(a.answer||"").trim();
   if(!answer||answer.length>3000){
    await d.ref.update({status:"rejected",publishReason:"Invalid submission length",publishedAt:admin.firestore.FieldValue.serverTimestamp()});
    continue;
   }
   const ref=db.collection("publishedQuestions").doc(a.questionId),snap=await ref.get();
   if(!snap.exists){await d.ref.update({status:"waiting_for_question"});continue;}
   const q=snap.data();
   if(a.authorPublicId&&q.authorPublicId&&a.authorPublicId===q.authorPublicId){await d.ref.update({status:"rejected",publishReason:"Users cannot answer their own questions",publishedAt:admin.firestore.FieldValue.serverTimestamp()});console.log("Rejected self-answer:",d.id);continue;}
   const answers=Array.isArray(q.answers)?q.answers:[];
   const isNewAnswer=!answers.some(x=>x.sourceAnswerId===d.id);
   if(isNewAnswer){
    answers.push({text:answer,authorPublicId:a.authorPublicId||"Learner",date:new Date().toISOString().slice(0,10),sourceAnswerId:d.id});
    await ref.update({answers,updatedAt:admin.firestore.FieldValue.serverTimestamp()});
   }
   if(a.authorPublicId&&a.authorPublicId!==q.authorPublicId){
    const awarded=await awardAnswerPoints(d.id,a.authorPublicId);
    if(awarded){
     const rewardId="points-answer-"+d.id;
     await db.collection("notifications").doc(rewardId).set({recipientPublicId:a.authorPublicId,type:"points_awarded",points:5,questionId:a.questionId,questionTitle:q.subject||q.question.slice(0,90),message:"You earned 5 points for sharing an answer!",createdAt:admin.firestore.FieldValue.serverTimestamp(),read:false},{merge:true});
    }
   }
   if(q.authorPublicId&&q.authorPublicId!==a.authorPublicId){
    const notificationId="answer-"+d.id;
    await db.collection("notifications").doc(notificationId).set({recipientPublicId:q.authorPublicId,type:"answer_received",questionId:a.questionId,questionTitle:q.subject||q.question.slice(0,90),questionSlug:q.slug||"",answerPreview:answer.slice(0,180),createdAt:admin.firestore.FieldValue.serverTimestamp(),read:false},{merge:true});
   }
   await d.ref.update({status:"published",publishedAt:admin.firestore.FieldValue.serverTimestamp()});
  }catch(e){console.error("Answer publishing failed",d.id,e.message);}
 }
 const docs=await db.collection("publishedQuestions").where("status","==","published").get(),index=[],urls=[];
 for(const d of docs.docs){const q=d.data(),s=q.slug||slug(q.subject||q.question)+"-"+d.id.slice(0,6),url="https://armaanshashvat2014-dot.github.io/MentorLoop-EDU/questions/"+s+"/";fs.mkdirSync(path.join("questions",s),{recursive:true});fs.writeFileSync(path.join("questions",s,"index.html"),html(q,s));index.push({id:d.id,title:q.subject||q.question.slice(0,90),question:q.question,authorPublicId:q.authorPublicId||"",url,answerCount:(q.answers||[]).length,answers:(q.answers||[]).map(a=>({text:String(a.text||""),authorPublicId:a.authorPublicId||""}))});urls.push("<url><loc>"+url+"</loc><changefreq>weekly</changefreq><priority>0.7</priority></url>");}
 fs.mkdirSync("data",{recursive:true});fs.writeFileSync("data/questions-index.json",JSON.stringify(index,null,2));
 const old=fs.existsSync("sitemap.xml")?fs.readFileSync("sitemap.xml","utf8"):"",staticUrls=[...old.matchAll(/<url>[\s\S]*?<\/url>/g)].map(m=>m[0]).filter(x=>!x.includes("/questions/"));
 fs.writeFileSync("sitemap.xml",'<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'+staticUrls.join("\n")+"\n"+urls.join("\n")+"\n</urlset>\n");
 console.log("Processed "+qs.size+" questions and "+ans.size+" answers; published pages: "+index.length);
}
main().catch(e=>{console.error(e);process.exit(1);});
