# Spec: Release gate — one story-linked scenario

Target: https://www.automationexercise.com/
Type: release-gate tracker lane — read-only, one scenario
Story: {{STORY}}

## Acceptance criteria
- The home page of the public demo site loads and shows its product listing.

## Scenarios
1. **Home page loads** — open the target; expect the site logo and at least one product card to be visible. Screenshot the page.
TestCase: {{CASE}}

## Notes
- Generic template: `story-spec-check.js prepare` replaces the two placeholders with the fixture story id and the pool Test Case id.
- Read-only: nothing is submitted and no account is created.
