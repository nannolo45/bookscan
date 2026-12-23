# The Chess Books tutorial

The app shows `bookscan/chess_app/help/`, which is made here. Don't edit that folder by hand. After a change to the app's screens:

1. `node shoot.js` takes the screenshots at phone size and notes where the marked buttons are (needs Playwright, takes about a minute). It prints MISSING for a button it can't find.
2. Change the words in `build.py`: one line for each button marked in `steps.js`, in the same order.
3. `python3 build.py` (needs Pillow) writes the tutorial into the app. `python3 build.py --web 0.1.70` makes the page for the web in `web/`.
