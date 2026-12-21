# Demo script (about 3 minutes)

**Before you start:** open the page in Recorded mode, speed 1x. If you want the live version, start the server first and pick Live.

## 1. Set the scene (30 seconds)
"Here's a request someone on your team might send: add a discount code to the orders API. Normally that's a ticket, a few days of back and forth, and a deploy window. Let's watch what happens when a team of agents picks it up."

Press **Run pipeline**.

## 2. Walk the stages (90 seconds)
- **Planner:** "It reads the request and the existing code, then writes a short plan you can read in ten seconds."
- **Coder:** "Now the change itself. You can see exactly which lines were added and removed—nothing hidden."
- **Tester:** "The tests run for real. If they fail, the run stops here and nothing ships."
- **Security:** "A second agent reviews the change. A serious finding stops the run too."

Click any stage chip to look back at what that agent produced.

## 3. The approval gate (30 seconds)
"This is the point I'd like you to remember. The agents did the legwork, but a person decides what ships. One click to approve."

Press **Approve deploy**. (Try **Reject** in another run to show that nothing ships.)

## 4. Close with the numbers (30 seconds)
Point to the strip at the bottom: time from request to staging, checks passed, and the single human approval.

"What would you want your team to spend the time they get back on?"

## Questions you may get
- **Is this real?** "The Live toggle runs real agents against a real test suite. Want to give it a request of your own?"
- **What stops it from shipping something bad?** "Tests, a security review, and a person with the final say."
- **Does it deploy to our cloud?** "Here the deploy is simulated. In a real engagement we'd connect it to your pipeline and your guardrails."
