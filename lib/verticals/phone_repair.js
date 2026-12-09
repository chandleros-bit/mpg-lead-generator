// lib/verticals/phone_repair.js
// Independent phone repair shops. Worked as walk-ins, not calls: the owner is
// usually behind the counter, so the pitch is made in person and the lead
// lives on the daily route (lib/route.js) instead of the call-desk Today list.
//
// The search for this vertical is the territory sweep in
// lib/phone-repair-refresh.js: these four queries run once per configured ZIP.
// The ZIPs, zones, chain lists and scoring weights are in config.json under
// phone_repair and weights.displacement_profiles.phone_repair.

export default {
  id: "phone_repair",
  label: "Phone repair",
  noun: "phone repair shop",
  walk_in: true,

  search: {
    // Google has no place type for phone repair, so the vertical is found by
    // Text Search alone. The phrasings come straight from how shops name
    // themselves.
    place_types: [],
    text_queries: [
      "phone repair",
      "cell phone repair",
      "iPhone screen repair",
      "computer and phone repair",
    ],
    // Only used by a one-off "Run search" from the tab. The territory sweep
    // keeps every result of these queries that is not a chain or a reject
    // type, because repair shops name themselves too loosely to verify by
    // keyword ("iDoc", "Gadget Guys", "Fruit Fix").
    name_keywords: [
      "repair*", "fix*", "phone*", "cell*", "iphone*", "screen*", "mobile*", "wireless",
      "gadget*", "device*", "tech*", "ifix*", "ufix*", "geek*", "doctor", "doc",
    ],
  },

  // Repair-shop POS platforms with payments built in. A shop running one takes
  // cards through the software it books repairs in, so switching processors
  // means switching how the counter runs. Scored as a penalty for this
  // vertical, the opposite of auto repair. Signatures are the vendors' own
  // domains, which their booking widgets and payment pages load from.
  software: {
    RepairDesk: ["repairdesk.co"],
    RepairShopr: ["repairshopr.com"],
    CellSmart: ["cellsmartpos.com"],
    RepairQ: ["repairq.io"],
  },
  software_chip: "repair software",
  checkout_keywords: ["book", "repair-form", "appointment", "quote"],

  scoring_profile: "phone_repair",
  volume: 0.5,
  decision_makers: ["Owner", "Store manager"],

  copy: {
    plural: "phone repair shops",
    ticket_label: "screen repair",
    ticket_example: 150,
    customer: "customer",
    software_hint: "repair software",
  },
};
