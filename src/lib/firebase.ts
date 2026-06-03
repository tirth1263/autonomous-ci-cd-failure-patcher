import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider } from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { getStorage } from "firebase/storage";
import { getAnalytics, isSupported } from "firebase/analytics";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY ?? "AIzaSyCaqsFr3BPtJv4OcCRcEZp8ibdvZ35ktWE",
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN ?? "auto-ci-cd-failure-patcher.firebaseapp.com",
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID ?? "auto-ci-cd-failure-patcher",
  storageBucket:
    import.meta.env.VITE_FIREBASE_STORAGE_BUCKET ?? "auto-ci-cd-failure-patcher.firebasestorage.app",
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID ?? "413663431415",
  appId: import.meta.env.VITE_FIREBASE_APP_ID ?? "1:413663431415:web:ff285da7dc086203a0a1f2",
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID ?? "G-RG9S3G2D39",
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
export const db = getFirestore(app);
export const storage = getStorage(app);

if (typeof window !== "undefined") {
  void isSupported().then((supported) => {
    if (supported) {
      getAnalytics(app);
    }
  });
}
