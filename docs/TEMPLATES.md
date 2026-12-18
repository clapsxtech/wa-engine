# WhatsApp templates to create in Gupshup

Every OTP, and every message sent more than 24 hours after the user last wrote to you, must use a template that Meta has approved. Create these in **Gupshup → your app → Templates**.

Once each one is approved, copy its **Template ID** into `scripts/seed.json`, replacing the matching `REPLACE_...` value. Then run `scripts/seed.sh`, or call `PUT /admin/templates` directly.

You share one number across every academy, so don't put an academy's name in the template text. Use a variable instead; the engine fills `{{tenant.brand_name}}` for you.

The `{{1}}`, `{{2}}`… placeholders must appear in the order shown. That order is the `params` array in `seed.json`.

## Authentication

| Engine name | Category | Body | Button |
|---|---|---|---|
| `otp` | AUTHENTICATION | *(fixed by Meta)* `{{1}} is your verification code. For your security, do not share this code.` Tick "add expiry: 5 minutes". | Copy code |

Optional: add `otp_<purpose>` (for example `otp_checkout`) to use a different OTP template for a given purpose. If none exists, the engine falls back to `otp`.

## LMS (Utility)

| Engine name | Category | Suggested body |
|---|---|---|
| `welcome_student` | UTILITY | Hi {{1}}, your {{2}} account is ready. Log in anytime: {{3}} |
| `course_enrolled` | UTILITY | Hi {{1}}, you're enrolled in {{2}} on {{3}}. Start here: {{4}} |
| `class_reminder` | UTILITY | Hi {{1}}, reminder: {{2}} starts at {{3}}. Join: {{4}} |
| `certificate_ready` | UTILITY | Congratulations {{1}}! Your certificate for {{2}} is ready: {{3}} |
| `payment_due` | UTILITY | Hi {{1}}, your payment of {{2}} for {{3}} is due on {{4}}. Pay here: {{5}} |
| `learning_nudge` | MARKETING | Hi {{1}}, your course {{2}} is waiting for you. Continue: {{3}} |

## Store

| Engine name | Category | Suggested body |
|---|---|---|
| `order_confirmed` | UTILITY | Hi {{1}}, thanks for your order #{{2}} at {{3}}. Total: {{4}}. We'll let you know when it ships. |
| `order_shipped` | UTILITY | Hi {{1}}, order #{{2}} has shipped with {{3}}. Track it: {{4}} |
| `order_delivered` | UTILITY | Hi {{1}}, order #{{2}} has been delivered. Reply here if anything isn't right. |
| `payment_failed` | UTILITY | Hi {{1}}, the payment for order #{{2}} didn't go through. Retry here: {{3}} |
| `cart_reminder_1` | MARKETING | Hi {{1}}, you left {{2}} in your cart at {{3}}. Complete your order: {{4}} |
| `cart_reminder_2` | MARKETING | Still thinking about {{2}}, {{1}}? Your cart is saved: {{3}} |

Meta charges MARKETING templates at a higher rate and only delivers them to users who haven't blocked marketing. Put "Reply STOP to unsubscribe" in their footer; the engine handles STOP and START automatically.

## Template features

- **Header image, video or document.** Set `media_type` (`image`, `video` or `document`) and `media_url` on the template row. The URL can contain placeholders. *This is not yet tested against a live Gupshup account.*
- **Dynamic URL button.** Set `button_params`, for example `["{{order_id}}"]`.
- **Partner API mode** (`GUPSHUP_MODE=partner`). Put the template **name** in `gupshup_template_id`, not the ID, and set `language` to the exact language code, such as `en` or `en_US`.
