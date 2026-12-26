const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, Timestamp, FieldValue } = require("firebase-admin/firestore");
initializeApp();
const db = getFirestore();
const { defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");

const githubActionsToken = defineSecret("GITHUB_ACTIONS_TOKEN");
const OWNER = "armaanshashvat2014-dot";
const REPO = "MentorLoop-EDU";
const WORKFLOW = "publish-questions.yml";
const REF = "main";

async function dispatchPublisher(event, collectionName) {
  const token = githubActionsToken.value();
  if (!token) {
    throw new Error("GITHUB_ACTIONS_TOKEN Firebase secret is not configured.");
  }

  const url = `https://api.github.com/repos/${OWNER}/${REPO}/actions/workflows/${WORKFLOW}/dispatches`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ ref: REF })
  });

  if (response.status !== 204) {
    const detail = await response.text();
    logger.error("GitHub workflow dispatch failed", {
      collection: collectionName,
      documentId: event.params.documentId,
      status: response.status,
      detail: detail.slice(0, 1000)
    });
    throw new Error(`GitHub Actions dispatch failed with HTTP ${response.status}`);
  }

  logger.info("Started MentorLoop Q&A publisher", {
    collection: collectionName,
    documentId: event.params.documentId
  });
}

exports.publishNewQuestion = onDocumentCreated(
  {
    document: "pendingQuestions/{documentId}",
    secrets: [githubActionsToken],
    retry: true
  },
  (event) => dispatchPublisher(event, "pendingQuestions")
);

exports.publishNewAnswer = onDocumentCreated(
  {
    document: "pendingAnswers/{documentId}",
    secrets: [githubActionsToken],
    retry: true
  },
  (event) => dispatchPublisher(event, "pendingAnswers")
);


// Automatic report moderation. Deterministic checks; no AI/API key required.
const DAY_MS = 86400000;
async function processReport(report, reportId, source) {
  const targetId = String(source === "reports" ? report.reportedUID : report.originalUID || "").trim();
  const reporterId = String(source === "reports" ? report.reporterPublicId : report.flaggedBy || "").trim();
  const reason = String(report.reason || (source === "flaggedMessages" ? report.text : "") || "").trim();
  const reportTime = source === "reports" ? report.time : report.flaggedAt;
  if (!targetId || !reporterId || targetId === reporterId || reason.length < 8 || !reportTime || typeof reportTime.toMillis !== "function") {
    logger.info("Dropped incomplete/uncertain report", { reportId, source }); return;
  }
  const targetRef = db.collection("leaderboard").doc(targetId);
  if (!(await targetRef.get()).exists) return;

  await db.collection("notifications").doc("moderation-report-" + source + "-" + reportId).set({
    recipientPublicId: targetId, type: "moderation_report",
    title: "A report was submitted about your account",
    message: "A report about your account was received and processed under MentorLoop's moderation rules.",
    createdAt: FieldValue.serverTimestamp(), read: false
  });

  const cutoff = Timestamp.fromMillis(Date.now() - DAY_MS);
  const [normal, chat] = await Promise.all([
    db.collection("reports").where("reportedUID", "==", targetId).get(),
    db.collection("flaggedMessages").where("originalUID", "==", targetId).get()
  ]);
  const entries = [];
  normal.forEach(d => { const x=d.data(); if(x.reporterPublicId && x.time && x.time.toMillis() >= cutoff.toMillis()) entries.push({id:"reports-" + d.id, reporter:String(x.reporterPublicId)}); });
  chat.forEach(d => { const x=d.data(); if(x.flaggedBy && x.flaggedAt && x.flaggedAt.toMillis() >= cutoff.toMillis()) entries.push({id:"flaggedMessages-" + d.id, reporter:String(x.flaggedBy)}); });
  const unique = [...new Map(entries.map(x=>[x.id,x])).values()];
  const counts = new Map();
  unique.forEach(x=>counts.set(x.reporter,(counts.get(x.reporter)||0)+1));
  const repeatedOne = [...counts.values()].some(n=>n>=4);
  const fourPeople = counts.size>=4;

  if (repeatedOne || fourPeople) {
    await targetRef.set({
      banned:false, banType:null, unbanAt:null, banReason:null,
      moderationStatus:"dropped_false_report_pattern",
      moderationUpdatedAt:FieldValue.serverTimestamp()
    },{merge:true});
    await db.collection("moderationEvents").doc("dropped-" + targetId + "-" + Math.floor(Date.now()/DAY_MS)).set({
      targetPublicId:targetId, action:"case_dropped_and_unbanned",
      reason: repeatedOne ? "four_from_same_reporter_within_24h" : "four_distinct_reporters_within_24h",
      reportCount:unique.length, createdAt:FieldValue.serverTimestamp()
    });
    return;
  }
  if (unique.length>=1) {
    const days = unique.length<=2 ? 1 : (unique.length%2===0 ? 3 : 2);
    await targetRef.set({
      banned:true, banType:"temporary", unbanAt:Timestamp.fromMillis(Date.now()+days*DAY_MS),
      banReason:"Automated report threshold", moderationStatus:"temporarily_banned",
      moderationUpdatedAt:FieldValue.serverTimestamp()
    },{merge:true});
  }
}
exports.moderateNewReport = onDocumentCreated({document:"reports/{reportId}",retry:true},
  event=>processReport(event.data.data(),event.params.reportId,"reports"));
exports.moderateFlaggedChatMessage = onDocumentCreated({document:"flaggedMessages/{reportId}",retry:true},
  event=>processReport(event.data.data(),event.params.reportId,"flaggedMessages"));
