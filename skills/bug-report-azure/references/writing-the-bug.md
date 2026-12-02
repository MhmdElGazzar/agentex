# Shaping defects into bugs — examples

Read this when a run has more than one defect, or before titling a bug. The rules are in
`SKILL.md` (Phase A, step 1); this file shows them applied. All names are examples.

## One root cause, one bug

Group defects whose failure has the same cause, even when they were found in different
scenarios. List every scenario in the one bug as evidence, so the fix can be verified
against all of them.

| Run defects | Same cause? | File |
|---|---|---|
| "Sort Z→A has no effect" and "Sort by price has no effect" | Yes: the sort control ignores every choice | **1 bug**: "Products: sorting has no effect (limited_user)", both scenarios in the steps or actual result |
| "Checkout blocked: Last Name required" and "Empty First Name shows the Last Name error" | Yes: typing in Last Name writes into First Name | **1 bug**, both scenarios listed |
| "Cart badge stops at 3" and "Cart page lists 3 of 6 items" | Yes: three "Add to cart" buttons do nothing | **1 bug**; the cart page is a consequence |
| "Product images wrong" and "Add to cart does nothing" | No: different components | **2 bugs** |

When the cause is unclear, file separately and say in each bug that it may be related to
the other. Never merge on a guess.

## Noise is offered, not decided

| Run finding | Offer on the screen |
|---|---|
| A console error from a third-party script (analytics, error tracker) on every page, for every user | "Skip (likely site-wide noise)", recommended |
| A console error only on the failing user's path | File it; it is evidence of the defect |
| A known, already-filed issue | "Skip (already tracked as PROJ-12)" when the duplicate check or the user names it |

The user's choice on the screen decides. A skipped finding stays in the run report.

## Titles

Shape: `<Feature>: <what breaks> (<affected user or role>)`. Lead with the feature so a
board sorted by title groups related bugs; name who is affected so the developer knows
how to reproduce it.

| Not this | This |
|---|---|
| "Bug in checkout" | "Checkout: Last Name input overwrites First Name (limited_user)" |
| "Images wrong" | "Products: every image shows a placeholder (limited_user)" |
| "Add to cart broken for some products" | "Cart: Add to cart does nothing for 3 of 6 products (limited_user)" |

Leave the user part out when every user is affected.

## The baseline screenshot

When the same screen passed for another user or other data in the same run, attach that
capture after the failing one. Label it in the attachment list: "baseline: standard_user,
same screen". A side-by-side pair shows the defect faster than any description.

Attach a baseline only when it shows the same screen in the same state; a different
screen confuses more than it helps.
