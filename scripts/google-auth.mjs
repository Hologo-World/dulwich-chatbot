// One-time setup: get a refresh token for the Admissions Google account.
//   1. Google Cloud Console → enable "Google Calendar API"
//   2. Create an OAuth client ID of type "Desktop app"
//   3. Run:  GOOGLE_CLIENT_ID=… GOOGLE_CLIENT_SECRET=… node scripts/google-auth.mjs
//   4. Sign in AS THE ADMISSIONS ACCOUNT, allow access
//   5. Copy the printed refresh token into Vercel as GOOGLE_REFRESH_TOKEN
import http from "node:http";
import { google } from "googleapis";

const PORT = 5555;
const auth = new google.auth.OAuth2(
  process.env.GOOGLE_CLIENT_ID,
  process.env.GOOGLE_CLIENT_SECRET,
  `http://localhost:${PORT}`,
);
const url = auth.generateAuthUrl({
  access_type: "offline",
  prompt: "consent", // always return a refresh token
  scope: [
    "https://www.googleapis.com/auth/calendar.events",
    "https://www.googleapis.com/auth/calendar.freebusy",
  ],
});
console.log(
  "\nOpen this link and sign in as the Admissions account:\n\n" + url + "\n",
);

http
  .createServer(async (req, res) => {
    const code = new URL(req.url, `http://localhost:${PORT}`).searchParams.get(
      "code",
    );
    if (!code) return res.end("Waiting for Google…");
    const { tokens } = await auth.getToken(code);
    res.end("Done. You can close this tab.");
    console.log("GOOGLE_REFRESH_TOKEN=" + tokens.refresh_token + "\n");
    process.exit(0);
  })
  .listen(PORT);
