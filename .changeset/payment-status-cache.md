---
"@talajs/api": patch
---

A payment module that was fixed (for example, USDC's gas wallet funded) takes payments again at once. Only a module's "ready" answer is now cached for 60 seconds; any other answer is asked again on the next request. Payments at the register always ask the module again, as online payments do.
