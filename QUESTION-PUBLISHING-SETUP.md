# MentorLoop EDU — AI-reviewed student Q&A setup

The Q&A pages and publishing workflow are committed. New Firestore submissions can start the GitHub Actions publisher immediately through Firebase event-triggered functions. The 10-minute schedule remains as a backup.

## 1. GitHub Actions secrets

In the GitHub repository, open **Settings → Secrets and variables → Actions**.

Confirm these repository secrets exist:

- `MY_API_KEY`: the private AI API key used by the MentorLoop AI endpoint. Keep it in GitHub Secrets; never put it in browser code or commit it.
- `FIREBASE_SERVICE_ACCOUNT_JSON`: the complete JSON credential for a Firebase Admin service account belonging to the `mentorloop-55a37` project. Keep it private and never commit it.

## 2. Deploy the Firestore event triggers (one-time setup)

The `functions/` folder contains two Firebase Functions:

- `publishNewQuestion` — runs when a document is created in `pendingQuestions`.
- `publishNewAnswer` — runs when a document is created in `pendingAnswers`.

Each function securely asks GitHub Actions to run `publish-questions.yml`. The GitHub token is stored as a Firebase Functions secret, not in the website or Firestore.

### Create a GitHub token

Create a fine-grained personal access token for **only** this repository:

1. GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens.
2. Select `armaanshashvat2014-dot/MentorLoop-EDU` as the repository.
3. Grant **Actions: Read and write** permission. No Contents permission is needed for the trigger token.
4. Generate the token and copy it once. Do not paste it into chat or commit it.

### Install Firebase CLI and deploy

From the repository folder in a terminal:

```bash
npm install -g firebase-tools
firebase login
firebase functions:secrets:set GITHUB_ACTIONS_TOKEN --project mentorloop-55a37
```

When prompted, paste the fine-grained GitHub token into the terminal prompt (not into a source file). Then deploy:

```bash
firebase deploy --only functions --project mentorloop-55a37
```

If the Firebase project requires the Blaze billing plan to deploy Cloud Functions, the Firebase project owner must review and handle that billing change. Do not enable billing without the account owner's approval. The deployed functions use a small amount of compute, but usage-based charges are possible.

If deployment reports a Firestore location/region mismatch, check the Firestore database location in Firebase Console and set the same region in both function options in `functions/index.js`, then redeploy.

## 3. Firestore rules and GitHub Pages

- Keep the currently working Firestore rules. Do not replace unrelated application rules.
- Confirm GitHub Pages is enabled for the branch containing the generated files (normally `main`).

## 4. How publishing works

1. A student submits a question or answer to Firestore.
2. The matching Firebase create-event trigger immediately dispatches the GitHub Actions workflow.
3. The workflow reviews pending submissions with the MentorLoop AI endpoint.
4. Approved questions get a permanent page under `/questions/<slug>/`; approved answers are added to the existing question page.
5. The workflow regenerates `data/questions-index.json` and `sitemap.xml`, then commits the generated static pages.
6. The existing 10-minute schedule remains as a backup in case an event trigger or dispatch is temporarily unavailable.

The workflow still uses the existing `MY_API_KEY` and `FIREBASE_SERVICE_ACCOUNT_JSON` GitHub secrets. The trigger token is separate and is stored only in Firebase Functions Secret Manager.
