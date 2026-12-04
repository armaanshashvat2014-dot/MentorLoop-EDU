# MentorLoop EDU — AI-reviewed student Q&A setup

The Q&A pages and publishing workflow are committed. The workflow is intentionally inactive until the two private GitHub Actions secrets below are configured.

## 1. Add repository secrets

In the GitHub repository, open **Settings → Secrets and variables → Actions → New repository secret**.

Add:

- `MY_API_KEY`: the same private AI API key used by Learning-AI-2. Copy it into this repository's secret store; do not edit Learning-AI-2, put the key in a source file, or share it in chat.
- `FIREBASE_SERVICE_ACCOUNT_JSON`: the complete JSON credential for a Firebase Admin service account belonging to the `mentorloop-55a37` Firebase project. Keep the JSON private. Never commit it.

## 2. Review and deploy Firestore rules

`firestore.rules` contains the rules needed for signed-in students to create pending question and answer submissions. It binds each submission's public ID to the signed-in user's `user_map` record.

Before deploying, compare this file with the rules currently active in Firebase. Merge the relevant helper functions and collection matches into the existing rules rather than replacing unrelated app rules. Check that no broad catch-all rule grants public writes to these collections. Deploy the merged rules from the Firebase Console or Firebase CLI.

## 3. Enable GitHub Pages

Confirm GitHub Pages is enabled for the repository and publishes from the branch containing these commits (normally `main`).

## 4. Run the workflow

Open **Actions → Review and publish student Q&A → Run workflow**. It also runs every 10 minutes after secrets are configured.

## What it does

1. Students submit to `pendingQuestions` or `pendingAnswers`.
2. The scheduled workflow checks new submissions with the MentorLoop AI endpoint.
3. Rejected content remains unpublished. Approved questions get a permanent page under `/questions/<slug>/`.
4. Approved answers are added to the existing question page.
5. The workflow regenerates `data/questions-index.json` and `sitemap.xml`, then commits the generated static pages.

The workflow uses Firebase Admin credentials only on GitHub's hosted runner. No AI key is sent to browser JavaScript. The GitHub Actions schedule is polling-based, so publication may take up to about 10 minutes after a submission, plus the build/publish time.
