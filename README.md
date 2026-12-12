# BackRooms

Private poker rooms for friends, with custom variants dealt by Chirag Sir.

## What's in this folder

- `server.js` runs the game. It shuffles, deals, checks every move and pays out pots, including side pots. Each player's browser only receives that player's own cards.
- `variants.js` describes a poker variant as rules the game can deal: cards per player, hands, discards, betting rounds, repeating rivers and the showdown. It also checks a variant makes sense and deals test hands.
- `chirag.js` lets Chirag Sir turn a description written in plain words into those rules, using Google Gemini (free) or Claude.
- `poker.js` works out who has the best hand.
- `public/index.html` is the website people see.
- `package.json` tells the hosting service what to install and how to start the site.

Built-in games: No Limit Hold'em, Pot Limit Omaha, Pineapple, Bomb Pot Hold'em and 2-2-2 Red River. These work without Chirag Sir.

## Step 1. Put it online (free, about 15 minutes)

1. **Make a GitHub account** at github.com if you don't have one.
2. **Create a repository.** Click the + at the top right, then New repository. Name it `backrooms` and click Create repository.
3. **Upload the files.** On the new repository page, click "uploading an existing file". Unzip `backrooms.zip`, open the `backrooms` folder, select everything inside it (including the `public` folder) and drag it onto the page. Click Commit changes.
4. **Make a Render account** at render.com. Choose "Sign up with GitHub" so the two are linked.
5. **Create the site.** In Render, click New, then Web Service. Pick your `backrooms` repository and fill in:
   - Build command: `npm install`
   - Start command: `npm start`
   - Instance type: Free

   Click Deploy. After a few minutes Render shows a link like `https://backrooms-xxxx.onrender.com`. That link is your website.

## Step 2. Connect Chirag Sir (free, about 5 minutes)

Writing new variants needs an AI key. Playing rooms, the built-in games and Chirag Sir's chat rules at the table do not.

**Free option: Google Gemini (recommended)**
1. Go to aistudio.google.com and sign in with your Google account.
2. Click Get API key, then Create API key. Copy the key and keep it private.
3. In Render, open your backrooms service, go to Environment, click Add Environment Variable and enter:
   - Key: `GEMINI_API_KEY`
   - Value: the key you copied
4. Save. Render restarts the site by itself. The Variant studio now works.

The free plan allows a handful of messages per minute, which is plenty for friends. If many people use it at once, Chirag Sir says he's busy and to wait a minute. Google may use what's sent on the free plan to improve its products, so don't type anything private into the studio.

If the studio shows an error about the model, open AI Studio, copy the name of a current Flash model (for example `gemini-3.8-flash`) and add it in Render as `AI_MODEL`.

**Paid option: Claude**
Use `ANTHROPIC_API_KEY` instead, with a key from platform.claude.com (add a little credit under Billing first). Each message costs roughly 1 to 5 US cents. If both keys are set, Gemini is used.

## Things to know

- The free Render plan puts the site to sleep after 15 minutes with nobody on it. The next visit wakes it up, which takes about a minute. A game in progress keeps it awake.
- Rooms live in the server's memory, so they disappear when the site sleeps or restarts.
- Saved variants live in each person's browser. Use Share on the Variants page to send one to a friend as a link.
- Big variants need fewer seats. For example, 6 cards each works for at most 7 players, because the deck only has 52 cards. The site tells you when you create the room.

## Changing the site once it's online

Your website always runs whatever files are in your GitHub repository. Render watches it: every time a file changes there, Render rebuilds the site by itself in 2 to 5 minutes. Your link stays the same.

**Small change (a word, a colour, a number):** open the file on GitHub, click the pencil icon, edit, then click Commit changes.

**Bigger change (new feature, bug fix):** ask Claude for the change and get the updated file(s). On GitHub click Add file, then Upload files, drag in the new files with the same names (inside `public` for `index.html`: open the `public` folder first) and click Commit changes. Files with the same name are replaced.

**Check it worked:** in Render, the Events tab shows "Deploy live" when the new version is up. If it shows "Deploy failed", the previous version keeps running, so nothing breaks for your friends. Open Logs, copy the red error lines and send them to Claude.

**Something went wrong:** in Render, Events lists past deploys. Click Rollback on the last one that worked.

Note: deploying restarts the server, so any open rooms close. Change things when nobody is playing.

## Run it on your own computer (optional)

Install Node.js from nodejs.org. Then open a terminal in this folder and run:

```
npm install
npm start
```

Open http://localhost:3000. To use Chirag Sir locally, start it with `GEMINI_API_KEY=your-key npm start`.
