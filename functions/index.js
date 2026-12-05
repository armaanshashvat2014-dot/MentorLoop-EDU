const { onDocumentCreated } = require("firebase-functions/v2/firestore");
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
