/* ---------------------------------------------------------------------------
   Your Firebase web config goes here.

   Where to find it:
     Firebase console -> your project -> Project settings (gear)
     -> General -> "Your apps" -> Web app -> "SDK setup and configuration"
     -> choose "Config" and copy the object.

   Then turn on, in the Firebase console:
     Build -> Authentication -> Sign-in method -> Google   (enable)
     Build -> Firestore Database -> Create database        (production mode)

   These values are NOT secret. Firebase web keys ship to every visitor's
   browser by design; your data is protected by the Firestore rules in
   firestore.rules, not by hiding this file. Committing it is normal.

   Leave the placeholders as they are and the app still works — it just
   keeps your ledger in this browser's local storage instead of the cloud.
--------------------------------------------------------------------------- */

window.THODAR_FIREBASE = {
  apiKey:            "REPLACE_ME",
  authDomain:        "REPLACE_ME.firebaseapp.com",
  projectId:         "REPLACE_ME",
  storageBucket:     "REPLACE_ME.appspot.com",
  messagingSenderId: "REPLACE_ME",
  appId:             "REPLACE_ME"
};
