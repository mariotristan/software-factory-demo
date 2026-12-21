# Demo script (about 4.5 minutes)

**Tip:** open the page with `?present=1` to see these steps, with talking points, in a bar at the top (arrow keys move between steps).

**Before you start:** open the page in Recorded mode, speed 1x. If you want the live version, start the server first and pick Live.

## 0. Meet the team (20 seconds)
The page opens on "Meet the team". Click two characters, for example the Coder and the Security agent, and read their one-liners. "Six agents, each with one job. You'll see all of them in action in a minute."

## 1. Set the scene (30 seconds)
"Here are three requests your team might send in the same afternoon: a discount code, order cancellation, and rejecting empty orders. Normally each one is a ticket, a few days of back and forth, and a deploy window. Let's watch what happens when teams of agents pick them all up at once."

Press **Run pipeline**. Turn **Animations** off if you want the page to stay still, for example if anyone in the room is sensitive to motion.

## 2. Walk the stages (90 seconds)
Three lanes start moving together. Say so: "Each lane is its own team of agents. They don't wait for each other." Then follow the discount lane, whose current stage opens inside the lane by itself:
- **Planner:** "It reads the request and the existing code, then writes a short plan you can read in ten seconds."
- **Coder:** "Now the change itself. You can see exactly which lines were added and removed—nothing hidden."
- **Tester:** "The tests run for real. Watch the squares: one of them just turned red." Pause here. The Tester chip turns red and the request token travels back to the coder.
- **Coder, again:** "The coding agent reads the failure and fixes its own mistake. It returned 404 where the request said 400." Point to the one-line diff, then the tests running again with every square green.
- **Security:** "A second agent reviews the change. A serious finding stops the run too."

Now look at the other lanes. "Order cancellation sailed through first time. And this one"—point at the third lane—"was stopped by the security reviewer, because quantities weren't validated. Notice it didn't hold anyone else up."

Then the fourth lane: "Discount validation. Security found a medium problem—a code like SAVE999 would make the total negative—and sent it back to the coder. The coder fixed it, the tests and the review ran again, and now it's waiting for you. Review is a loop, not a one-shot gate."

Click any stage chip, in any lane, to look back at what that agent produced.

## 3. The approval queue (30 seconds)
"This is the point I'd like you to remember. The agents did the legwork, but a person decides what ships. Every item that passed its checks waits here for you."

Press **Approve deploy** on one item. Press **Reject** on the other to show that nothing ships.

## 4. Close with the numbers (30 seconds)
Point to the strip at the bottom: items shipped and stopped, the time the batch took in parallel against one after another, the self-correction, and the human approval each item needed.

"What would you want your team to spend the time they get back on?"

## Questions you may get
- **Is this real?** "The Live toggle runs real agents against a real test suite. Want to give it a request of your own?"
- **What stops it from shipping something bad?** "Tests, a security review, and a person with the final say. You just watched the tests catch a mistake and the agent fix it."
- **Do the parallel changes conflict?** "Each lane works in its own copy here. In a real engagement we'd add a merge step, and the same checks would run on the merged result."
- **Does it deploy to our cloud?** "Here the deploy is simulated. In a real engagement we'd connect it to your pipeline and your guardrails."
