# FreshBhoj API Reference

**Interactive docs: [`{host}/swagger`](http://localhost:3000/swagger)** — every endpoint,
with request bodies, response schemas and a working *Try it out*.
Also served at `{host}/api/v1/docs`; the raw spec is at `{host}/swagger-json`.

Base URL: `{host}/api/v1`

Every successful response is wrapped by `TransformInterceptor`:

```json
{ "success": true, "statusCode": 200, "message": "…", "data": { }, "timestamp": "…" }
```

Failures come back through `HttpExceptionFilter`:

```json
{ "success": false, "statusCode": 400, "message": "…", "errors": null, "path": "…", "timestamp": "…" }
```

`errors` carries the per-field list when validation rejects the body. Errors the
client has to branch on also carry a machine-readable `code` plus any data needed
to act on it — for example a cart conflict returns:

```json
{
  "success": false, "statusCode": 409,
  "message": "Your cart has items from Annapurna Kitchen. Clear it to order from a new kitchen?",
  "code": "CART_KITCHEN_CONFLICT",
  "existingKitchen": { "id": "cd4e…", "name": "Annapurna Kitchen" }
}
```

**Auth.** Send `Authorization: Bearer <accessToken>`. Access tokens live 15 minutes;
the app rotates them against `POST /auth/token/refresh`. Routes marked _public_ work
signed-out, but personalise (favourites, likes, follows) when a token is present.

---

## Auth — `/auth`

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/auth/account-type` | public | Which OTP flow a phone belongs to (`CUSTOMER` or `KITCHEN`). |
| POST | `/auth/otp/send` | public | Send a 6-digit OTP. Limits: 5/hour per number, 60/hour per IP (429 + `retryAfterSeconds`). |
| POST | `/auth/otp/verify` | public | Verify OTP → `{ isNewUser, user, tokens }`. Creates the user on first login. |
| POST | `/auth/token/refresh` | public | Rotate the refresh token → new pair. |
| POST | `/auth/logout` | ✅ | Revoke refresh tokens. |
| GET | `/auth/me` | ✅ | Current user. |

With `OTP_DEV_MODE=true` (local only, ignored when `NODE_ENV=production`) the OTP is always `123456` and is echoed back as `devOtp`.
`REVIEWER_TEST_PHONES` numbers always get their fixed OTP. In production no other number can use `123456`.

**OTP brute-force protection** (customer `/auth/*` and partner `/partner/auth/*`, including account deletion):
5 wrong codes per phone lock that phone for 15 minutes (`429`, body has `code: "RATE_LIMITED"` and `retryAfterSeconds`), even for the correct code;
100 wrong codes per IP per 15 minutes. Counters live in Postgres (`rate_limit_buckets`), so they work on serverless.

## Profile — `/customer/profile`

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/customer/profile` | ✅ | Fresh profile from the DB. |
| POST | `/customer/profile/complete` | ✅ | Onboarding step 1 (multipart: `fullName`, `email?`, `profileImage?`). Flips status to `ACTIVE`. |
| PATCH | `/customer/profile/image` | ✅ | Replace the avatar. |
| PATCH | `/customer/profile/location` | ✅ | Onboarding step 2 — save the chosen area. |
| PATCH | `/customer/profile/fcm-token` | ✅ | Store the push token. |

## Catalog — `/catalog`

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/catalog/categories` | public | Breakfast / Lunch / Dinner / Healthy Snacks. |
| GET | `/catalog/cuisines` | public | Style-of-food pills (Thali, Biryani…) with meal counts. |
| GET | `/catalog/goal-tags` | public | Goal chips with labels, icons and descriptions. |
| GET | `/catalog/areas?q=&city=` | public | Serviceable localities. |
| GET | `/catalog/serviceability?locality=&pincode=` | public | Never 404s — returns `serviceable:false` plus nearby areas so the app can show a warm "not here yet" state. |

## Home — `/home`

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/home/feed` | public* | `{ greeting, currentSlot, goalTags, categories, trendingReels, activeOrders }`. Kitchens and meals come from `GET /kitchens` and `GET /meals`. |
| GET | `/home/search-suggestions` | public | Trending searches + popular kitchens for the empty Search screen. |

## Meals — `/meals`

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/meals` | public* | Paginated feed. Filters: `q`, `goalTags`, `slots`, `foodTypes`, `category`, `kitchenId`, `minPrice`, `maxPrice`, `maxCalories`, `minProtein`, `openOnly`, `sortBy`. |
| GET | `/meals/:id` | public* | Detail: full nutrition + pre-computed `macroSplit`, ingredients, allergens, customisation groups. |
| GET | `/meals/:id/similar` | public* | "You may also like". |
| GET | `/meals/:id/reviews` | public | Reviews for one dish. |
| GET | `/meals/favorites` | ✅ | The user's favourites. |
| GET | `/meals/trending-nearby?lat=&lng=` | public* | Demand-ranked meals within a radius. |
| POST | `/meals/:id/favorite` | ✅ | Toggle favourite. |

`sortBy`: `recommended` · `rating` · `price_low` · `price_high` · `calories_low` · `protein_high` · `prep_time_low` · `newest`

**Ratings:** every `rating` (kitchen, meal, reel kitchen, order kitchen, dashboard, review summary `average`) is `null` until there is at least one review. Render `null` as "New", never `0.0`.

`openOnly=true` filters before pagination, so pages stay full and `meta.total` counts only orderable meals (same for `GET /kitchens`).

## Kitchens — `/kitchens`

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/kitchens` | public | List. Filters: `q`, `city`, `locality`, `verifiedOnly`, `openOnly`, `sortBy`. |
| GET | `/kitchens/:idOrSlug` | public* | Profile with counts, trust signals and `isFollowing`. |
| GET | `/kitchens/:id/media` | public | Phase-1 photo/video gallery. |
| GET | `/kitchens/:id/menu` | public* | Meals, in the same card shape as the Home feed. |
| GET | `/kitchens/:id/reviews` | public | Reviews (`sortBy`: `recent`/`highest`/`lowest`/`helpful`). |
| GET | `/kitchens/:id/reviews/summary` | public | Average + 5→1 star histogram. |
| GET | `/kitchens/:id/subscription-plans` | public | Active subscription plans the kitchen offers. |
| POST | `/kitchens/:id/follow` | ✅ | Follow / unfollow. |
| GET | `/kitchens/following` | ✅ | Kitchens the user follows. |

## Cart — `/customer/cart`

A cart holds meals from **one kitchen**. Adding from another returns
`409 CART_KITCHEN_CONFLICT` with the existing kitchen; resend with
`replaceCart: true` to start fresh.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/customer/cart` | ✅ | Cart with server-computed pricing and `checkout.blockers`. |
| GET | `/customer/cart/count` | ✅ | Badge count. |
| POST | `/customer/cart/items` | ✅ | Add (`mealId`, `quantity`, `customizationIds`, `specialInstructions`, `replaceCart`). |
| PATCH | `/customer/cart/items/:itemId` | ✅ | Change quantity (0 removes the line). |
| DELETE | `/customer/cart/items/:itemId` | ✅ | Remove a line. |
| DELETE | `/customer/cart` | ✅ | Empty the cart. |
| POST | `/customer/cart/coupon` | ✅ | Apply a code — 400 carries the human reason. |
| DELETE | `/customer/cart/coupon` | ✅ | Remove the coupon. |
| POST | `/customer/cart/coins` | ✅ | Redeem as many FreshBhoj Coins as the cart qualifies for. |
| DELETE | `/customer/cart/coins` | ✅ | Stop redeeming coins. |
| GET | `/coupons?itemsTotal=` | public | Live offers, flagged against the subtotal. |

Pricing lives in `common/utils/pricing.ts`: ₹45 delivery, free above ₹499, 5% tax
on the post-discount subtotal, ₹99 minimum order. The cart preview and order
placement call the same helpers, so the quoted total is the charged total.

## Addresses — `/customer/addresses`

`GET /customer/addresses` · `GET /customer/addresses/default` · `POST /customer/addresses` ·
`PATCH /customer/addresses/:id` · `PATCH /customer/addresses/:id/default` · `DELETE /customer/addresses/:id`

The first saved address becomes the default; deleting the default promotes the
next most recent, so a user is never left without one.

## Orders — `/customer/orders`

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/customer/orders` | ✅ | Place from the cart. Re-prices server-side. COD → `PLACED`; everything else → `PENDING_PAYMENT`. While `PAYMENTS_ENABLED` is not `true` the default `paymentMethod` is `COD` and `UPI`/`CARD`/`WALLET` return `400 { code: "PAYMENTS_DISABLED" }`. |
| GET | `/customer/orders?status=&page=&limit=` | ✅ | History, newest first. |
| GET | `/customer/orders/active` | ✅ | Orders in flight. |
| GET | `/customer/orders/:id` | ✅ | Full detail with items, bill and address snapshot. |
| GET | `/customer/orders/:id/tracking` | ✅ | Slim payload for polling (~15s): stepper, ETA, kitchen, partner, support. |
| POST | `/customer/orders/:id/confirm-payment` | ✅ | Release to the kitchen, empty the cart, redeem the coupon. |
| POST | `/customer/orders/:id/fail-payment` | ✅ | Mark failed — the cart is left intact for a retry. |
| POST | `/customer/orders/:id/cancel` | ✅ | Only before `PREPARING`. |
| POST | `/customer/orders/:id/reorder` | ✅ | Rebuild the cart, reporting anything no longer available. |
| POST | `/customer/orders/:id/simulate/:status` | ✅ | **Dev only** — walk an order through the stepper. |
| GET | `/customer/orders/:id/messages` | ✅ | Chat thread with the kitchen. Opening it marks the kitchen's messages read. |
| POST | `/customer/orders/:id/messages` | ✅ | Send a message (`{ body }`, max 500 chars). |
| POST | `/customer/orders/:id/messages/read` | ✅ | Mark the kitchen's messages read. |

`scheduledFor` (for `slotType: SCHEDULED`) must be at least 10 minutes ahead and at most 7 days out.
Cancelling a wallet-paid order returns the money to the wallet, and any FreshBhoj Coins spent on it come back — whoever cancels (customer or kitchen).

Status flow: `PENDING_PAYMENT → PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`,
with `CANCELLED` reachable up to `PREPARING`. Transitions are guarded by
`ALLOWED_TRANSITIONS` in `orders.constants.ts`.

## Reviews — `/customer/reviews`

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/customer/reviews/kitchens/:kitchenId` | ✅ | Write a review. Passing a delivered `orderId` earns the Verified badge and is enforced one-per-order. |
| GET | `/customer/reviews/pending` | ✅ | Delivered orders still awaiting a rating. |
| POST | `/customer/reviews/:id/helpful` | ✅ | Mark helpful. |

Writing a review recomputes the denormalised `rating`/`ratingCount` on the kitchen
and the meal, so every card can show a rating without an aggregate query.

## Reels — `/reels`

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/reels?feed=&kitchenId=&q=` | public* | `for_you` · `trending` · `following`. Each reel can carry a shoppable `meal`. |
| GET | `/reels/:id` | public* | Deep-link target. |
| POST | `/reels/:id/like` | ✅ | Like / unlike. |
| POST | `/reels/:id/save` | ✅ | Save / unsave. |
| POST | `/reels/:id/view` | public | Fire-and-forget view count. |
| POST | `/reels/:id/share` | public | Share count. |
| GET | `/reels/saved` | ✅ | Saved reels. |

## Support — `/support`

`GET /support/contact` (public; `whatsapp` is `null` when `SUPPORT_WHATSAPP` is unset) · `GET /support/faqs?category=` (public; built-in answers when the table is empty) ·
`GET|PATCH /support/notification-preferences` · `GET /support/profile-stats`

## Legal — `/legal`

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/legal` | public | Terms, Privacy and Content Policy with their sections. |
| GET | `/legal/:key` | public | One document (`terms` · `privacy` · `content`): `{ key, title, updatedAt, sections[] }`. |

## Notifications — `/customer/notifications`

The customer inbox is derived from records that already exist — order status events,
messages from the kitchen, wallet credits and subscription decisions — so nothing has to
remember to "send" one. The only stored state is `User.notificationsReadAt`.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/customer/notifications?category=&page=&limit=` | ✅ | Newest first. `category`: `ORDER` · `SUBSCRIPTION` · `WALLET` · `BROADCAST` (admin offers/news; `data.deepLink`). Returns `{ items, meta, unreadCount }`. |
| GET | `/customer/notifications/unread-count` | ✅ | Badge count. |
| POST | `/customer/notifications/read-all` | ✅ | Mark everything read. |

## Wallet, payment methods, subscriptions, referral, stories

| Area | Endpoints |
|---|---|
| Wallet | `GET /customer/wallet` · `GET /customer/wallet/transactions` · `POST /customer/wallet/topup` · `GET /customer/wallet/withdrawals` · `POST /customer/wallet/withdraw` |
| Payment methods | `GET /customer/payment-methods` (cards) · `PATCH|DELETE /customer/payment-methods/:id…` · `GET|POST /customer/payment-methods/upi` · `PATCH /customer/payment-methods/upi/:id/default` · `DELETE /customer/payment-methods/upi/:id` |
| Subscriptions | `POST /customer/subscriptions` · `POST /customer/subscriptions/quote` · `GET /customer/subscriptions` · `GET /customer/subscriptions/:id` · `POST …/:id/pause|resume|cancel` · `POST /customer/subscriptions/pause-all` · `POST …/:id/deliveries/:date/meal` |
| Referral | `GET /referral/me` (`code`, `coinsBalance`, `invitesCount`, `hasRedeemed`, `referrerBonusCoins`, `refereeBonusCoins`) · `POST /referral/redeem` |
| Stories | `GET /stories?city=` · `GET /stories/kitchens/:id` · `POST /stories/:id/seen|like|share` |


## Public config & quote (no auth)

Everything the apps and website used to hard-code. All values are what the server actually applies.

| Method | Path | Returns |
|---|---|---|
| GET | `/config` | One call with every block below, plus `categories`, `cuisines`, `faqs`. Each block fails independently to `[]`. |
| GET | `/config/support` | `{ whatsapp: {number,url} \| null, email, phone \| null, hours }` from `SUPPORT_WHATSAPP`/`SUPPORT_PHONE`/`SUPPORT_EMAIL`/`SUPPORT_HOURS` |
| GET | `/config/pricing` | `{ currency, deliveryFeeRs, freeDeliveryAboveRs, taxRatePercent, minOrderValueRs, coins:{minOrderValueRs,maxRedeemablePerOrder,coinValueRs}, partnerCommissionPercent, paymentsEnabled, paymentMethods:[{value,label,available}] }` |
| GET | `/config/filters` | `{ goalTags, foodTypes, slots, mealSortOptions, kitchenSortOptions }` (`value`/`label` pairs matching the `sortBy`, `foodTypes`, `slots` query params) |
| GET | `/config/onboarding-slides` | `{ customer:[{id,title,body,icon}], partner:[…] }` |
| GET | `/config/plans` | `{ partnerPremium:{purchasable,tiers:[{tier,priceRs,isMostPopular,features}]}, customerSubscription:{billingCycles,mealsPerDayOptions,deliveryDays,defaultPricePerMealRs} }` |
| GET | `/config/cities` | `[{ city, state, areas:[{locality,pincode}] }]` from active serviceable areas |
| GET | `/config/categories`, `/config/faqs?category=` | Same data as `/catalog/categories`, `/support/faqs` |

**`POST /cart/quote`** (public, nothing saved). Body `{ kitchenId?, items:[{ mealId, quantity?, customizationIds? }], couponCode? }` (1-30 items).
Returns exactly what the cart/order would charge (same `buildPriceBreakdown`), minus coins (sign-in only):

```json
{ "kitchen": { "id","name","slug","logoUrl","isVerified","rating": null,"prepTimeMins","isOpenNow" },
  "items": [{ "mealId","name","image","foodType","quantity","unitPrice","lineTotal","isAvailable","customizations":[] }],
  "itemCount": 2,
  "coupon": { "code": null, "title": null, "discount": 0, "invalidReason": null },
  "pricing": { "itemsTotal","deliveryFee","taxes","couponDiscount","coinDiscount","discount","totalAmount",
               "freeDeliveryApplied","amountToFreeDelivery","minOrderValue","freeDeliveryAbove","taxRatePercent" },
  "checkout": { "canCheckout": true, "blockers": [] },
  "paymentsEnabled": false }
```
Errors: `404` unknown/removed meal, `400 CART_KITCHEN_CONFLICT` for items from two kitchens, `400` for an invalid add-on or body.

`GET /kitchens` (public) returns only `ACTIVE` (approved) kitchens: `{ id, slug, name, tagline, logoUrl, coverImage, isVerified, rating|null, ratingCount, followerCount, specialities[], kitchenType, locality, city, prepTimeMins, openingHours, isOpenNow, signatureDish|null }` - use it for the website "Near you" rail (`?city=&locality=&sortBy=`).

## Bhoju assistant - `POST /bhoju/chat` (public, no auth)

Customer-facing food buddy (website-parity tone: food + FreshBhoj only, never invents prices/offers/order status, short structured replies (lead line, max 3 "- " bullets, optional closing; ~60 words), Hinglish if the user writes Hinglish). A customer JWT is ignored; none is needed.

Body: `{ "message": string (1..500, trimmed), "history"?: [{ "role": "user"|"bhoju", "text": string }] (last 6 used), "city"?: string (<=60, restricts dish suggestions to that kitchen city), "channel"?: "web"|"app" (default "app") }`. Unknown fields are rejected (400).

```json
{ "success": true, "statusCode": 200, "message": "Bhoju replied",
  "data": { "reply": "...", "source": "AI", "suggestions": ["High protein", "Light dinner", "Delivery fee"],
  "meals": [{ "id": "uuid", "name": "Paneer Bowl", "kitchenName": "Green Kitchen", "price": 180, "calories": 420, "protein": 28, "isVeg": true, "imageUrl": "https://..." }] } }
```

- `source`: `AI` (Gemini) or `TEMPLATE` (deterministic reply, used when GEMINI_API_KEY is missing, quota/error, or the 15s timeout). It never returns 5xx for AI problems. `reply` is plain text: first line = short lead, then up to 3 lines starting with `- ` (bullet; text before `:` is a label), optional closing line; no markdown. `suggestions` is always max 3 short chips (<=22 chars). `meals` is optional (omitted unless the question is about food and real dishes matched), max 3, `calories`/`protein` may be null, `imageUrl` omitted when the meal has none; open `MealDetail` with `id`.
- Grounding: food queries (protein, dal, light/dinner, "under 500 kcal", veg/non-veg, dish names) look up real meals (`isAvailable`, kitchen `ACTIVE`, max 5) and Gemini may recommend only those; if none match, Bhoju says so. Facts (delivery fee, free-delivery threshold, tax, COD-only while `PAYMENTS_ENABLED` is false, support contact) come from server config.
- `channel: "web"` (marketing site): never returns `meals` and never names dishes, kitchens or prices. For food questions the reply states real counts (matching available meals and distinct ACTIVE kitchens, same matching as the app) and ends with a download nudge; zero matches says kitchens are joining soon. No store URLs are configured, so it says "App launching soon, pre-register at freshbhoj.com/pre-register". Delivery/payments/Bhoj Fit questions behave as for the app.
- Errors: `400` validation (empty/whitespace message, over 500 chars, bad history role); `429 { code: "RATE_LIMITED", retryAfterSeconds }` at 10 messages/min and 60/hour per IP.

## Payments gate

`PAYMENTS_ENABLED` (default off). Until it is `true`, no client call can mark anything paid: `UPI`/`CARD`/`WALLET` orders and subscriptions,
`POST /customer/orders/:id/confirm-payment`, `POST /customer/wallet/topup|withdraw`, `POST /partner/wallet/topup`, `POST /partner/premium/purchase`,
`POST /partner/ads/campaigns` (and applying an ad suggestion), `POST /partner/fssai-assistance/confirm-payment`
all return `400 { "code": "PAYMENTS_DISABLED", "message": "... is not available yet ..." }`. COD ordering is unaffected. Do not turn the flag on until a gateway verifies payments server-side.

## Kitchen AI draft - `POST /partner/profile/ai-draft` (kitchen JWT)

Alias: `POST /partner/kitchen/ai-draft`. Returns a draft and **never saves anything**. Uses Gemini; if the key is missing, the call fails or exceeds ~22s the response is a deterministic template draft (`source: "TEMPLATE"` + `notice`), never a 5xx.
Typical latency with AI is 5-15s, show a loader. Limit: 10 drafts per kitchen per hour (`429`).

Request (all optional except `kitchenName`):
```json
{ "kitchenName": "Annapurna Kitchen", "cuisine": "North Indian home style", "kitchenType": "HOME_KITCHEN",
  "city": "Jaipur", "area": "Malviya Nagar", "notes": "pure veg, Jain options", "language": "en", "includeMenu": true }
```
`language`: `en` (default) | `hi` | `hinglish`.

Response `data`:
```json
{
  "source": "AI",                       // or "TEMPLATE"
  "notice": null,                       // set when falling back
  "profile": {                          // send unchanged: PATCH /partner/kitchen (UpdateKitchenProfileDto)
    "tagline": "...", "description": "...",
    "cuisineSlugs": ["thali"],          // only slugs that exist in the cuisines table
    "specialities": ["North Indian", "Home-style"],
    "prepTimeMins": 30, "opensAt": "08:00", "closesAt": "22:30"
  },
  "operatingHours": [                   // 7 items; each (minus dayOfWeek) is a valid body for PUT /partner/operating-hours/:dayOfWeek
    { "dayOfWeek": "MONDAY", "isClosed": false, "session1Start": "11:00", "session1End": "15:00", "session2Start": "18:30", "session2End": "22:30" }
  ],
  "suggestions": { "minimumOrderRs": 149, "deliveryRadiusKm": 4, "platformMinimumOrderRs": 99 },   // informational only
  "menu": [                             // 6-8 items (empty when includeMenu=false)
    { "meal": {                         // POST /partner/menu body once images + calories + proteinG are added
        "name": "Dal Tadka Rice Bowl", "description": "...", "images": [], "price": 135, "foodType": "VEG",
        "isJainAvailable": true, "categorySlug": "lunch", "cuisineSlug": "thali",
        "slots": ["LUNCH","DINNER"], "prepTimeMins": 25, "isAvailable": false },
      "priceRange": { "minRs": 110, "maxRs": 160 } }     // not part of the save body
  ],
  "menuNeedsBeforeSave": ["images", "calories", "proteinG"],   // get nutrition from POST /partner/menu/analyze
  "disclaimer": "..."
}
```
The draft never contains FSSAI numbers, addresses, phone numbers, ratings or awards (the prompt forbids them and the server strips anything that looks like one). `categorySlug`/`cuisineSlug` are omitted when the table has no matching row. The write DTOs are strict, so send `profile` and `menu[].meal` exactly as returned.

## Private documents

`POST /partner/upload` with `purpose=DOCUMENT` or `FSSAI_ASSISTANCE_DOCUMENT` stores the file **privately** (never made public). The response is `{ url, previewUrl, isPrivate }`: send `url` to the save endpoints, show `previewUrl` (a 15-minute signed link). Document `fileUrl`s returned by `GET /partner/onboarding/status` and the FSSAI assistance/admin endpoints are re-signed on every read.

## Errors

Unexpected server errors return `{ success:false, statusCode:500, message:"Internal server error" }` with no internals; details go to the server log only. Prisma unique/not-found/foreign-key errors map to `409`/`404`/`409`. OTP provider (SMS) failures return `503` with a generic message.

## Kitchen partner — `/partner/**` (kitchen JWT, `aud: kitchen`)

Full request/response schemas live in Swagger (`/swagger`, tags "Kitchen · …"). Contract notes that are easy to get wrong:

- Write DTOs are strict (`forbidNonWhitelisted`): never echo read-model fields such as customization `id`s back on create/update.
- `PUT /partner/operating-hours/:dayOfWeek` takes the **string** enum `MONDAY`…`SUNDAY` (not 0–6); `GET /partner/operating-hours` returns `dayOfWeek` the same way.
- `PATCH /partner/menu/:id` accepts `customizationGroups` — when present it **replaces** all of the dish's groups (`[]` clears them); omit it to leave them untouched. Menu reads (`GET /partner/menu`, `/:id`, create/update responses) include `cuisineSlug` (nullable).
- `GET /partner/subscriptions?q=` matches the subscriber's name **or phone number**.
- `POST /partner/fssai-assistance/cancel` is only allowed while the request is `PENDING_PAYMENT` (400 afterwards).
- `GET /partner/payouts/summary` → `lastPayout` is the full payout record (`amount`, `status`, `requestedAt`, `paidAt`, …), not a `{amount, occurredAt}` stub.

---

## Running it

```bash
npm install
cp .env.example .env          # then fill in DATABASE_URL and the JWT secrets
npx prisma migrate deploy     # or: npm run db:migrate  (dev)
npm run db:seed               # 3 kitchens, 11 meals, 4 reels, 8 areas, coupons, FAQs
npm run start:dev             # → http://localhost:3000/swagger (Swagger is off when NODE_ENV=production)
```

If the database already has tables but no `_prisma_migrations` (created with
`prisma db push`), baseline it first:

```bash
npx prisma migrate resolve --applied 20260314083354_init_auth_schema
npx prisma migrate resolve --applied 20260315182705_add_web_preregistration
npx prisma migrate deploy
```

## Verifying it

```bash
npm run openapi:check    # generates the spec without a DB; flags undocumented responses
npm run openapi:export   # writes openapi.json (for client codegen)
npm run smoke            # end-to-end journey against a running, seeded server
```

`npm run smoke` walks OTP login → onboarding → discovery → cart → checkout →
payment → tracking → review → reorder → reels, and asserts the rules that break
quietly: price arithmetic, the one-kitchen-per-cart conflict, cart survival on a
failed payment, status-transition guards, and public-vs-personalised responses.

`* public` = browsable signed-out, personalised when a bearer token is sent.
