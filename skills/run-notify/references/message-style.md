# Writing the notification explanation

The script adds the title, verdict, counts, environment, duration, top defects and report
location. You write only the explanation above them: **two or three sentences, under 600
characters**, in the configured language.

## What to say
1. That the run finished, and what was tested.
2. What matters most: what is broken and what it means for a person using the product. If
   everything passed, say that plainly.
3. What to do next, only if there is something real to do (a blocked environment, a decision
   waiting).

## How to say it
- Write the way you would tell a teammate: short sentences, everyday words.
- Name the actual thing ("paying with a new card fails"), not "some issues were identified".
- No hype, no filler openers, no emoji, no exclamation marks, no "not only… but".
- Don't repeat the numbers or the defect titles; they are listed right below.
- A team message can open with a short greeting. A blocked run is "blocked", never "failed", and
  a run with blocked or unrun scenarios is never described as passing.

## What never goes in
- Anything the run did not show: no guessed causes, no promises about fixes.
- Credentials, tokens, user names, environment variable names, internal URLs. The script rejects
  links and `.env` values.
- Names of people.

## Examples

English:

> Hi team, the checkout run on QC is done. Browsing and the cart work well, but paying with a
> newly added card isn't possible, so checkout can't be completed that way.

> The login suite finished and everything passed.

Arabic (simple Modern Standard Arabic; keep product terms as they appear in the app):

> مرحباً بالجميع، انتهى اختبار الدفع على بيئة QC. التصفح والسلة يعملان جيداً، لكن لا يمكن إتمام
> الدفع ببطاقة جديدة.
