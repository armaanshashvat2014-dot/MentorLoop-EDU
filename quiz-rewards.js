// Shared rewards and certificate progress for MentorLoop quizzes.
import { getApps, initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";
import { getFirestore, doc, getDoc, runTransaction, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyBOP356DMuNyWQyHDbksw0i_dWXfXsbQvI",
  authDomain: "mentorloop-55a37.firebaseapp.com",
  projectId: "mentorloop-55a37"
};
const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

export async function awardQuizPoints(correctAnswers, pointsPerAnswer = 2, quizId = "general") {
  const user = auth.currentUser;
  if (!user) throw new Error("Sign in to save quiz points to your MentorLoop account.");
  const dateKey = new Date().toISOString().slice(0, 10);
  const claimKey = `ml_quiz_reward_${quizId}_${dateKey}`;
  if (localStorage.getItem(claimKey)) return { awarded: 0, alreadyClaimed: true };
  const amount = Math.max(0, Number(correctAnswers) || 0) * pointsPerAnswer;
  const mapping = await getDoc(doc(db, "user_map", user.uid));
  const publicId = mapping.exists() && mapping.data().publicId;
  if (!publicId) throw new Error("Your MentorLoop account mapping is missing. Please sign in again.");
  const ref = doc(db, "leaderboard", publicId);
  const total = await runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    const data = snap.exists() ? snap.data() : {};
    const next = (Number(data.points) || 0) + amount;
    tx.set(ref, { publicId, name: data.name || user.displayName || "Student", points: next }, { merge: true });
    return next;
  });
  localStorage.setItem(claimKey, "1");
  return { awarded: amount, total, alreadyClaimed: false };
}


export async function awardGeographyPoints(correctAnswers) {
  const user = auth.currentUser;
  if (!user) throw new Error("Sign in to save quiz points to your MentorLoop account.");
  const mapping = await getDoc(doc(db, "user_map", user.uid));
  const publicId = mapping.exists() && mapping.data().publicId;
  if (!publicId) throw new Error("Your MentorLoop account mapping is missing. Please sign in again.");
  const ref = doc(db, "leaderboard", publicId);
  const amount = Math.min(20, Math.max(0, Number(correctAnswers) || 0) * 2);
  return await runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    const data = snap.exists() ? snap.data() : {};
    const lastReward = data.geographyRewardAt?.toMillis?.() || 0;
    if (lastReward && Date.now() - lastReward < 86400000) {
      return { awarded: 0, cooldown: true, total: Number(data.points) || 0 };
    }
    const next = (Number(data.points) || 0) + amount;
    tx.set(ref, { publicId, name: data.name || user.displayName || "Student", points: next, geographyRewardAt: serverTimestamp() }, { merge: true });
    return { awarded: amount, cooldown: false, total: next };
  });
}

export function recordCertificateQuiz(score, totalQuestions) {
  const correct = Math.max(0, Number(score) || 0);
  const total = Math.max(0, Number(totalQuestions) || 0);
  const percent = total ? Math.round(correct / total * 100) : 0;
  localStorage.setItem("ml_last_quiz_score", String(percent));
  if (percent < 80) return { qualified: false, percent };
  const tests = Number(localStorage.getItem("ml_tests_taken") || 0) + 1;
  const totalScore = Number(localStorage.getItem("ml_total_score") || 0) + correct;
  const totalQuestionsSaved = Number(localStorage.getItem("ml_total_questions") || 0) + total;
  localStorage.setItem("ml_tests_taken", String(tests));
  localStorage.setItem("ml_total_score", String(totalScore));
  localStorage.setItem("ml_total_questions", String(totalQuestionsSaved));
  return { qualified: true, percent };
}

export function showQuizFinish(card, { title = "Quiz Complete", score, total, pointsEarned, qualified, extra = "" }) {
  const percent = total ? Math.round(score / total * 100) : 0;
  card.innerHTML = `
    <h2>${title}</h2>
    <p>Quiz score: <strong>${score}/${total}</strong> (${percent}%)</p>
    ${pointsEarned === undefined ? "" : `<p>Points earned: <strong>⭐ ${pointsEarned}</strong></p>`}
    <p>${qualified ? "🎓 This quiz counts towards your certificate!" : "You need 80% or higher for this quiz to count towards your certificate."}</p>
    ${extra}
    <button type="button" id="quizDashboard">🏠 Go to Dashboard</button>
    <button type="button" id="quizCertificate">🎓 View Certificate</button>
  `;
  card.querySelector("#quizDashboard").addEventListener("click", () => location.href = "dashboard-v2.html");
  card.querySelector("#quizCertificate").addEventListener("click", () => location.href = "certificate.html");
}
