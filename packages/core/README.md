# Core
Pure auction rules from BUILD_SPEC.md sections 9, 12 and 14. No I/O and no
runtime dependencies. Times are epoch milliseconds; money is integer minor units.

`settings.ts` defines every value a merchant (`ShopSettings`) or the app owner
(`PlatformConfig`: plan prices, fees, caps, limits) can change in the admin.
