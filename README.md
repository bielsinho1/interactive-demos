# Interactive explainers

Six small working models by Gabriel Neves, live at https://bielsinho1.github.io/interactive-demos/

| Piece | Question |
| :--- | :--- |
| [`remedy`](remedy/) | You can take one hour of work off a pharmacy counter. Which hour? |
| [`plena`](plena/) | Which change to a clinic's fax desk helps, and what does each one miss? |
| [`ordo-labs`](ordo-labs/) | How far can one integration limit move the verdict of a lab report? |
| [`blank-bio`](blank-bio/) | When is it worth testing patients before they enter a trial? |
| [`ambral`](ambral/) | With eight calls and sixty customers, how much does a score add to a plain rule? |
| [`graphide`](graphide/) | At what point do more test machines stop helping? |

Concept pieces, not commissioned by or affiliated with the companies that inspired them. The data is simulated or invented. Each page lists its assumptions, sources and limits.

`nozomi/` is a separate page made for a job application.

## How it is put together

Plain HTML, CSS and JavaScript, with no build step. In each folder, `model.js` holds the calculations and does not touch the page, and `app.js` draws it.

The pages use JavaScript modules, so open them through a local server:

```
python3 -m http.server 8000
```

The tests need Node 22 or later and no packages:

```
node --test test/*.test.mjs
```

They compare each model with something worked out separately. Examples are Erlang C and Pollaczek-Khinchine for the pharmacy queue, brute-force packing for the test machines, the ICH M10 acceptance rules on constructed lab runs, and printed t-table values for the trial.

Built with the help of AI tools. Fonts are under the SIL Open Font License, with a copy in each `fonts/` folder.
