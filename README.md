# BackRooms

Private poker rooms for friends, with custom variants dealt by Chirag Sir.

## What's in this folder

- `server.js` runs the game. It shuffles, deals, checks every move and pays out pots, including side pots. Each player's browser only receives that player's own cards.
- `variants.js` describes a poker variant as rules the game can deal: cards per player, hands, discards, betting rounds, repeating rivers and the showdown. It also checks a variant makes sense and deals test hands.
- `chirag.js` lets Chirag Sir turn a description written in plain words into those rules, using the Claude API.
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

## Step 2. Connect Chirag Sir (about 10 minutes, costs a few cents per conversation)

Writing new variants needs a Claude API key. Playing rooms does not.

1. Go to platform.claude.com and make an account.
2. Add a small amount of credit under Billing. Each message to Chirag Sir costs roughly 1 to 5 US cents.
3. Open API keys, click Create key and copy it. Treat it like a password: don't post it anywhere.
4. In Render, open your backrooms service, go to Environment, click Add Environment Variable and enter:
   - Key: `ANTHROPIC_API_KEY`
   - Value: the key you copied
5. Save. Render restarts the site by itself. The Variant studio now works.

Optional: add `CLAUDE_MODEL` to use a different Claude model. The default is `claude-sonnet-5-5`.

## Things to know

- The free Render plan puts the site to sleep after 15 minutes with nobody on it. The next visit wakes it up, which takes about a minute. A game in progress keeps it awake.
- Rooms live in the server's memory, so they disappear when the site sleeps or restarts.
- Saved variants live in each person's browser. Use Share on the Variants page to send one to a friend as a link.
- Big variants need fewer seats. For example, 6 cards each works for at most 7 players, because the deck only has 52 cards. The site tells you when you create the room.

## Changing something later

Edit a file on GitHub (open it and click the pencil icon), then click Commit changes. Render updates the site by itself in a couple of minutes.

## Run it on your own computer (optional)

Install Node.js from nodejs.org. Then open a terminal in this folder and run:

```
npm install
npm start
```

Open http://localhost:3000. To use Chirag Sir locally, start it with `ANTHROPIC_API_KEY=your-key npm start`.
