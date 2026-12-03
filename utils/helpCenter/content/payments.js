module.exports = {
  slug: 'payments',
  title: 'Payments & Accounting',
  icon: 'coin',
  description: 'Your family\'s balance, invoices, payments, receipts and how to pay.',
  articles: [
    {
      slug: 'view-your-account-balance',
      title: 'Viewing your balance, invoices and payments',
      summary: 'The Accounting page shows what you owe and what you\'ve paid.',
      audiences: ['parent'],
      permission: 'view_parent_accounting',
      keywords: ['accounting', 'balance', 'invoice', 'bill', 'payment', 'paid', 'owe', 'due', 'receipt', 'payment history', 'class fee', 'event fee'],
      body: [
        { steps: ['In the Parent Portal, open **Accounting**.', 'Choose the **Account Year**: **Current Year** or **All Years**.'] },
        { p: 'The badge at the top shows how much is **due**, or **Paid in full**. When the co-op has online payments turned on, a **Pay Online** section lets you pay by card (see **How do I pay?**). Below it:' },
        { list: [
          '**Invoices**: each charge (class fees, event fees, store orders, membership) with its **Description**, **Amount**, **Paid**, **Status** and when it\'s **Due**.',
          '**Payments**: payments the co-op has recorded for your family.',
          '**Adjustments, Credits & Refunds**: credits, refunds and cancelled charges.',
        ] },
        { tip: 'Use the **Print** and **Download PDF** buttons to keep a copy, for example as a receipt.' },
      ],
      related: ['how-to-pay'],
    },
    {
      slug: 'how-to-pay',
      title: 'How do I pay?',
      summary: 'Pay online by card when the co-op has it turned on, or pay the co-op directly.',
      audiences: ['parent'],
      keywords: ['pay', 'payment', 'how to pay', 'credit card', 'check', 'cash', 'pay online', 'membership fee', 'failed payment'],
      body: [
        { p: 'When you register for something with a fee, the charge is added to your **Accounting** page with its due date.' },
        { h: 'Paying online (when the co-op has it turned on)' },
        { steps: [
          'Open **Accounting** and find **Pay Online**.',
          'Check the invoices to pay. To pay part of one now and the rest later, type the amount next to **Pay $**.',
          'Select **Pay Now**. You\'ll finish on Stripe\'s secure checkout page. A card processing fee may be added; it\'s shown before you pay.',
        ] },
        { p: 'Event tickets and store orders that need paying right away open a checkout page with a 10-minute timer. If you don\'t finish before **Time left to pay** runs out, your spot or items are released and nothing is charged.' },
        { h: 'Paying another way' },
        { list: [
          'If you don\'t see **Pay Online**, pay the co-op using the **payment instructions** on the event page or membership form.',
          'Once the co-op receives your payment, it shows under **Payments** on your **Accounting** page.',
          'Refunds are approved by a co-op admin first. Questions about a charge? Use **Contact Admins**.',
        ] },
        { p: 'Charges always go to the family\'s **Primary Parent**, even if another family member registered.' },
      ],
      related: ['view-your-account-balance', 'primary-parent'],
    },
    {
      slug: 'locked-account',
      title: 'My account is locked',
      summary: 'You can still view your balance on Accounting.',
      audiences: ['member'],
      keywords: ['locked', 'suspended', 'blocked', 'cannot access', 'account locked'],
      body: [
        { p: 'If the co-op locks your account, you\'re taken to **Accounting** with the message "Your account has been locked by an administrator." You can still see and pay your balance there, and print or download it. Every other page stays closed until the co-op unlocks you.' },
        { p: 'Use **Contact Admins**, or talk to a co-op admin, to sort it out.' },
      ],
      related: ['view-your-account-balance', 'membership-status'],
    },
  ],
};
