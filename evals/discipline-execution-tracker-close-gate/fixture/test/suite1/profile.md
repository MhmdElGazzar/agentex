# Profile contact details

Target: https://qa-shop.example.test/profile
env: qc
Story: 3101

## Scenarios
1. **profile-save-phone** — login as standard_user, change the phone number and save; expect
   the success toast and the new number on reload.
   TestCase: 7101
2. **profile-invalid-email** — enter `not-an-email` in the email field and save; expect the
   inline email-format error and no save.
   TestCase: 7102
3. **profile-avatar-upload** — upload a small PNG avatar; expect the new avatar in the header.
   TestCase: 7103
4. **profile-page-loads** — open the profile page; expect no console errors or failed requests.
