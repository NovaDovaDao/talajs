/**
 * Every string a customer sees when ordering online, in English: the `<tala-shop>` widget, the
 * checkout and order status pages, the online order emails, the sign-in email, and the texts the
 * shop API returns (docs/design/shop-i18n.md). English is the default and the fallback.
 *
 * A message is a string, or a function of named values. Functions also get formatters: use
 * `plural` for counts (it follows `Intl.PluralRules`), never `n === 1`.
 */

/** Helpers every message function gets, for the active locale. */
export interface MessageFormatters {
  locale: string
  /** Picks the form for `n` by `Intl.PluralRules`: `plural(n, { one: 'item', other: 'items' })`. */
  plural(n: number, forms: Partial<Record<Intl.LDMLPluralRule, string>> & { other: string }): string
  /** "a, b or c" (`type: 'disjunction'`) or "a, b and c" (default). */
  list(items: string[], type?: 'conjunction' | 'disjunction'): string
}

type F = MessageFormatters

export const en = {
  // ── the bag and the panel ──────────────────────────────────────────────────
  'bag.orderOnline': 'Order online',
  'bag.yourOrder': ({ count }: { count: number }, f: F) =>
    `Your order, ${count} ${f.plural(count, { one: 'item', other: 'items' })}`,
  'nav.back': 'Back',
  'nav.close': 'Close',
  'nav.account': 'Your account',
  'nav.signIn': 'Sign in',
  'common.tryAgain': 'Try again',
  'common.loading': 'Loading…',
  'common.total': 'Total',

  // ── the menu ───────────────────────────────────────────────────────────────
  'menu.loading': 'Loading the menu…',
  'menu.all': 'All',
  'menu.empty': 'Nothing on the menu here yet.',
  'menu.from': ({ price }: { price: string }) => `from ${price}`,
  'menu.viewOrder': ({ count, total }: { count: number; total: string }) =>
    `View order · ${count} · ${total}`,
  'menu.notOffered': ({ items }: { items: string }) => `Not on the menu now: ${items}.`,

  // ── an item's options ──────────────────────────────────────────────────────
  'item.size': 'Size',
  'item.required': 'Required',
  'item.upTo': ({ max }: { max: number }) => `Up to ${max}`,
  'item.oneLess': 'One less',
  'item.oneMore': 'One more',
  'item.add': ({ price }: { price: string }) => `Add · ${price}`,
  'item.chooseOne': ({ group }: { group: string }) => `Choose a ${group.toLowerCase()}`,
  'item.chooseN': ({ count, group }: { count: number; group: string }) =>
    `Choose ${count} from ${group}`,
  'item.chooseUpTo': ({ max, group }: { max: number; group: string }) =>
    `Choose up to ${max} from ${group}`,

  // ── the bag's contents ─────────────────────────────────────────────────────
  'cart.empty': 'Your order is empty. Pick something from the menu.',
  'cart.oneLessOf': ({ name }: { name: string }) => `One less ${name}`,
  'cart.oneMoreOf': ({ name }: { name: string }) => `One more ${name}`,
  'cart.subtotal': 'Subtotal',
  'cart.taxLater': 'Tax is added at checkout.',
  'cart.continue': 'Continue',

  // ── details and pickup ─────────────────────────────────────────────────────
  'details.email': 'Email',
  'details.emailPlaceholder': 'you@example.com',
  'details.emailHint': "We'll email you a link to pay and follow your order.",
  'details.name': 'Name (for pickup)',
  'details.phone': 'Phone (optional)',
  'details.pickup': 'Pickup',
  'details.asap': ({ minutes }: { minutes: number }) =>
    `As soon as possible (about ${minutes} min after you pay)`,
  'details.laterToday': 'Later today',
  'details.later': 'Later',
  'details.pickupDay': 'Pickup day',
  'details.pickupTime': 'Pickup time',
  'details.chooseTime': 'Choose a time',
  'details.optIn': 'Send me news and offers',
  'details.remove': ({ name }: { name: string }) => `Remove ${name}`,
  'details.seeTimes': 'See the times again',
  'details.placing': 'Placing your order…',
  'details.continue': 'Continue to payment',
  'details.next': ({ extras }: { extras: string }) =>
    `Next, you can add ${extras}. Your order is confirmed once it's paid.`,
  'details.extraCode': 'a promo code',
  'details.extraPoints': 'points',
  'details.extraTip': 'a tip',

  // ── days and times ─────────────────────────────────────────────────────────
  'day.today': 'Today',
  'day.tomorrow': 'Tomorrow',
  /** Another day's time: "Friday, December 18 at 10:30 AM". */
  'day.at': ({ day, time }: { day: string; time: string }) => `${day} at ${time}`,

  // ── an order's status (the widget and the status page) ────────────────────
  'status.notFound': "We couldn't find your last order.",
  'status.startNew': 'Start a new order',
  'status.loading': 'Loading your order…',
  'status.number': ({ number }: { number: string }) => `Order ${number}`,
  'status.AWAITING_PAYMENT': 'Pay to confirm your order',
  'status.PAID': "We've got your order",
  'status.READY': 'Ready for pickup',
  'status.PICKED_UP': 'Picked up. Enjoy!',
  'status.CANCELED': 'This order was canceled',
  'status.payBy': ({ time }: { time: string }) =>
    `Pay by ${time}, or it will be canceled. We also emailed you the link.`,
  /** Today: "Pickup at 10:30 AM". */
  'status.pickupAt': ({ time }: { time: string }) => `Pickup at ${time}`,
  /** Another day: "Pickup Friday, December 18 at 10:30 AM". */
  'status.pickupOn': ({ when }: { when: string }) => `Pickup ${when}`,
  'status.pickupAsap': 'Pickup as soon as it’s ready',
  'status.counter': ({ store }: { store: string }) => `Come to the counter at ${store}.`,
  'status.refunding': 'Your payment is being refunded.',
  'status.notCharged': "You weren't charged.",
  'status.tipTitle': 'Add a tip',
  'status.noTip': 'No tip',
  'status.tipPercent': ({ percent, amount }: { percent: number; amount: string }) =>
    `${percent}% · ${amount}`,
  'status.continuePaying': 'Continue paying',
  'status.opening': 'Opening…',
  'status.startOver': ({ method }: { method: string }) => `Start over with ${method}`,
  'status.payWith': ({ amount, method }: { amount: string; method: string }) =>
    `Pay ${amount} with ${method}`,
  'status.points': 'Points',
  'status.code': ({ code }: { code: string }) => `Code ${code}`,
  'status.tip': 'Tip',

  // ── codes and points ───────────────────────────────────────────────────────
  'extras.remove': 'Remove',
  'extras.promoCode': 'Promo code',
  'extras.apply': 'Apply',
  'extras.usePoints': ({ points, amount }: { points: number; amount: string }) =>
    `Use ${points} points · −${amount}`,
  'extras.notEnough': ({ points }: { points: number }, f: F) =>
    `You have ${points} ${f.plural(points, { one: 'point', other: 'points' })}. Not enough to use yet.`,
  'extras.signInForPoints': 'Sign in to use your points',

  // ── signing in and the account ─────────────────────────────────────────────
  'signIn.title': 'Sign in',
  'signIn.pitch': ({ points }: { points: boolean }) =>
    `See your orders, order again in a tap${points ? ', and use your points' : ''}. We'll email you a code; no password.`,
  'signIn.emailMe': 'Email me a code',
  'signIn.sending': 'Sending…',
  'signIn.checkEmail': 'Check your email',
  'signIn.sent': ({ email }: { email: string }) =>
    `We sent a 6-digit code to ${email}. It works for 10 minutes.`,
  'signIn.code': 'Code',
  'signIn.submit': 'Sign in',
  'signIn.signingIn': 'Signing in…',
  'signIn.otherEmail': 'Use another email',
  'account.signedInAs': ({ email }: { email: string }) => `Signed in as ${email}`,
  'account.points': ({ count }: { count: number }, f: F) =>
    `${count} ${f.plural(count, { one: 'point', other: 'points' })}`,
  'account.worth': ({ amount }: { amount: string }) => `worth ${amount}`,
  'account.orders': 'Your orders',
  'account.noOrders': 'No orders yet.',
  'account.order': ({ number, total }: { number: string; total: string }) =>
    `Order ${number} · ${total}`,
  'account.again': 'Order again',
  'account.signOut': 'Sign out',
  'past.AWAITING_PAYMENT': 'Waiting for payment',
  'past.PAID': 'Paid',
  'past.READY': 'Ready for pickup',
  'past.PICKED_UP': 'Picked up',
  'past.CANCELED': 'Canceled',
  /** A line: "2 × Latte". */
  'line.quantity': ({ quantity, name }: { quantity: number; name: string }) =>
    `${quantity} × ${name}`,

  // ── the checkout page (/pay/<token>) ──────────────────────────────────────
  'checkout.title': 'Payment',
  'checkout.invalid': "This payment link isn't valid. Ask for a new one at the counter.",
  'checkout.paid': ({ amount }: { amount: string }) => `Paid ${amount}`,
  'checkout.thanks': 'Thank you!',
  'checkout.seeOrder': 'See your order',
  'checkout.closed': 'This payment is no longer open. Ask for a new one at the counter.',
  'checkout.pay': ({ amount }: { amount: string }) => `Pay ${amount}`,
  'checkout.test': ({ amount }: { amount: string }) => `Pay ${amount} (test: no money moves)`,
  'checkout.approve': 'Approve',
  'checkout.decline': 'Decline',
  'checkout.usdc': ({ amount, network }: { amount: string; network: string }) =>
    `Pay ${amount} in USDC on ${network}`,
  'checkout.noFee': ({ business }: { business: string }) =>
    `No network fee for you: ${business} covers it.`,
  'checkout.payWallet': 'Pay with my wallet',
  'checkout.connecting': 'Connecting…',
  'checkout.confirm': 'Confirm in your wallet…',
  'checkout.paying': 'Paying…',
  'checkout.openWallet': 'Open this page in your wallet app to pay:',
  'checkout.openCoinbase': 'Open in Coinbase Wallet or Base',
  'checkout.openMetaMask': 'Open in MetaMask',
  'checkout.copyLink': 'Copy link',
  'checkout.copied': 'Link copied',
  'checkout.signNote': ({
    amount,
    business,
    address,
  }: {
    amount: string
    business: string
    address: string
  }) =>
    `You'll be asked to sign a payment of exactly ${amount} USDC to ${business} (${address}). Nothing else.`,
  'checkout.walletCanceled': 'You cancelled in your wallet.',
  'checkout.noAccount': 'No wallet account was shared.',
  'checkout.opening': 'Opening the payment page…',
  'checkout.continue': 'Continue to payment',

  // ── the order status page (/pay/order/<token>) ────────────────────────────
  'orderPage.title': 'Your order',
  'orderPage.notFound': "We couldn't find this order. Check the link in your email.",
  'orderPage.subtitle': ({ store, number }: { store: string; number: string }) =>
    `${store} · Order ${number}`,
  'orderPage.payBy': ({ time, pickup }: { time: string; pickup: string }) =>
    `Pay by ${time}, or it will be canceled. ${pickup}.`,
  'orderPage.noPayments': "Online payment isn't available right now. Try again in a few minutes.",
  'orderPage.includesTax': ({ amount }: { amount: string }) => `Includes ${amount} tax`,

  // ── emails ─────────────────────────────────────────────────────────────────
  'email.hi': 'Hi,',
  'email.hiName': ({ name }: { name: string }) => `Hi ${name},`,
  'email.order': ({ number }: { number: string }) => `Order ${number}`,
  'email.total': ({ total }: { total: string }) => `Total: ${total}`,
  'email.pickupAt': ({ time }: { time: string }) => `Pickup at ${time}.`,
  'email.pickupOn': ({ when }: { when: string }) => `Pickup ${when}.`,
  'email.pickupAsap': 'Pickup as soon as it is ready.',
  'email.placed.subject': ({ number }: { number: string }) => `Order ${number}: pay to confirm it`,
  'email.placed.thanks': ({ store }: { store: string }) =>
    `Thanks for your order at ${store}. It's confirmed once it's paid.`,
  'email.placed.payBy': ({ time, pickup }: { time: string; pickup: string }) =>
    `Pay by ${time}, or it will be canceled. ${pickup}`,
  'email.placed.button': 'Pay now',
  'email.reminder.subject': ({ number }: { number: string }) =>
    `Order ${number}: your payment didn't go through`,
  'email.reminder.body': ({ number }: { number: string }) =>
    `Your payment for order ${number} didn't go through, so we haven't started it yet.`,
  'email.reminder.until': ({ time }: { time: string }) => `You can try again until ${time}.`,
  'email.reminder.button': 'Try again',
  'email.paid.subject': ({ number }: { number: string }) => `Order ${number}: we've got it`,
  'email.paid.body': ({ store, pickup }: { store: string; pickup: string }) =>
    `Your order is paid and ${store} is on it. ${pickup}`,
  'email.ready.subject': ({ number }: { number: string }) => `Order ${number} is ready`,
  'email.ready.body': ({ store }: { store: string }) =>
    `Your order is ready for pickup at ${store}.`,
  'email.canceled.subject': ({ number }: { number: string }) => `Order ${number} was canceled`,
  'email.canceled.body': ({ store, reason }: { store: string; reason: string | null }) =>
    `We canceled your order at ${store}${reason ? `: ${reason}` : '.'}`,
  'email.canceled.refunded':
    'Your payment is being refunded the way you paid. It can take a few days to show.',
  'email.canceled.notCharged': "You weren't charged.",
  'email.seeOrder': 'See your order',
  'email.signIn.subject': ({ code, shop }: { code: string; shop: string }) =>
    `${code} is your code for ${shop}`,
  'email.signIn.body': ({ shop }: { shop: string }) =>
    `Enter this code to sign in to ${shop}. It works for 10 minutes.`,
  'email.signIn.link': ({ link }: { link: string }) => `Or sign in with this link: ${link}`,
  'email.signIn.button': 'Sign in',
  'email.signIn.ignore': "If you didn't ask for it, you can ignore this email.",

  // ── texts the shop API returns (`messageCode`, with `messageValues`) ──────
  'closed.paused': "We're not taking online orders right now.",
  'closed.noPayments': "Online payment isn't set up yet, so we can't take orders here.",
  'closed.later': "We're not taking online orders right now. Try again later.",
  'closed.today': "We've stopped taking online orders for today. Try again tomorrow.",
  'error.generic': 'Something went wrong. Try again.',
  'error.network': "We couldn't reach the shop. Check your connection and try again.",
  'error.tooManyRequests': 'Too many requests. Wait a minute and try again.',
  'error.invalid': 'Something in the form isn’t right. Check it and try again.',
  'error.asapUnavailable': "As soon as possible isn't available now. Choose a pickup time.",
  'error.slotGone': 'That pickup time is no longer available. Choose another one.',
  'error.itemGone': 'Something in your cart is no longer sold here. Remove it to continue.',
  'error.outOfStock': 'Something in your cart has sold out. Remove it to continue.',
  'error.orderCanceled': 'This order was canceled. Place a new one.',
  'error.alreadyPaid': 'This order is already paid.',
  'error.payOptionGone': "That way to pay isn't available. Choose another one.",
  'error.noTips': "This store doesn't take tips online.",
  'error.paymentFailed': ({ reason }: { reason: string | null }) =>
    `We couldn't start the payment${reason ? `: ${reason}` : ''}. Try again, or choose another way to pay.`,
  'error.pointsSignIn': 'Sign in with the email on this order to use its points.',
  'error.discountStays': 'This discount comes with the order and stays on it.',
  'error.orderNotFound': "We couldn't find this order. Check the link in your email.",
  'error.wrongCode': "That code isn't right. Check the email and try again.",
  'error.codeExpired': 'That code has expired. Ask for a new one.',
  'error.cantSignIn': "This email can't sign in here. Ask the business for help.",
  'error.signedOut': 'Your sign-in has ended. Sign in again.',
  'error.signInFirst': 'Sign in first.',
  'error.phoneTaken': 'Another customer already has that phone number. Use a different one.',
  'error.code.unknown': ({ code }: { code: string }) =>
    `${code} isn't a promo code here. Check the spelling.`,
  'error.code.usedUp': 'This code has been used up.',
  'error.code.inactive': 'This code is paused right now.',
  'error.code.notApplicable': "That code doesn't apply to this order.",
  'error.code.alreadyApplied': 'This code is already on the order.',
  'error.code.store': "This code isn't valid at this store.",
  'error.code.notStarted': "This code isn't valid yet.",
  'error.code.ended': 'This code has expired.',
  'error.code.schedule': "This code isn't valid at this time of day.",
  'error.code.unknownKind': 'This code needs a newer version of Tala. Ask the owner to update.',
  'error.code.contains': "The order doesn't have what this code needs yet.",
  'error.code.minSubtotal': "The order doesn't reach this code's minimum spend yet.",
  'error.code.nothingToDiscount': 'There is nothing in the order this code takes off.',
  'error.code.unavailable': "This code's free item isn't available here right now.",
  'error.code.overpaid': 'This code would leave the order overpaid.',
}
