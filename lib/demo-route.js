// lib/demo-route.js
// Made-up phone repair shops for ?demo=1, so the route view can be seen and
// tested with no database and no start point. Names, phones and owners are
// invented; the 555-01xx numbers are reserved for fiction.
const HOURS = { periods: [1, 2, 3, 4, 5, 6].map((day) => ({ open: { day, hour: 10 }, close: { day, hour: 19 } })) };

const SHOPS = [
  ["Fry Road Phone Fix", "21000 Demo Fry Rd, Katy, TX 77449, USA", 29.836, -95.718, 78, [{ code: "pos", label: "Square on site" }], { name: "Ana Ruiz", source: "comptroller" }],
  ["Mason Screen Repair", "1500 Demo S Mason Rd, Katy, TX 77450, USA", 29.762, -95.751, 74, [], null],
  ["Grand Parkway Wireless Repair", "24000 Demo Westheimer Pkwy, Katy, TX 77494, USA", 29.731, -95.776, 71, [{ code: "chain_check", label: "Check: carrier dealer (Cricket)" }], null],
  ["Cinco Ranch Cell Doctor", "23500 Demo Cinco Ranch Blvd, Katy, TX 77494, USA", 29.737, -95.792, 69, [], { name: "Minh Tran", source: "comptroller" }],
  ["Katy Mills Gadget Repair", "5000 Demo Katy Mills Cir, Katy, TX 77494, USA", 29.776, -95.810, 66, [{ code: "repair_software", label: "RepairDesk: built-in payments" }], null],
  ["Morton Ranch iRepair", "19000 Demo Morton Rd, Katy, TX 77449, USA", 29.828, -95.690, 64, [{ code: "new_this_month", label: "New this month" }], null],
  ["Old Town Phone and Tablet", "5700 Demo 1st St, Katy, TX 77493, USA", 29.787, -95.824, 61, [], null],
  ["Clay Road Cell Repair", "20500 Demo Clay Rd, Katy, TX 77449, USA", 29.858, -95.703, 58, [{ code: "pos", label: "Clover on site" }], null],
  ["Pin Oak Device Clinic", "1000 Demo Pin Oak Rd, Katy, TX 77494, USA", 29.775, -95.770, 55, [], null],
  ["Westgreen Screen Pros", "3000 Demo Westgreen Blvd, Katy, TX 77449, USA", 29.807, -95.704, 52, [], null],
  ["Peek Road Phone Lab", "2000 Demo Peek Rd, Katy, TX 77450, USA", 29.770, -95.735, 49, [], null],
  ["Kingsland Repair Hub", "21500 Demo Kingsland Blvd, Katy, TX 77450, USA", 29.781, -95.727, 46, [], null],
];

export function demoRouteLeads() {
  return SHOPS.map(([name, address, lat, lng, score, flags, owner], i) => ({
    id: 9001 + i,
    place_id: `DEMO_PR_${i + 1}`,
    name, address, lat, lng, score, flags, owner,
    phone: `(281) 555-01${String(10 + i)}`,
    bucket: score >= 70 ? "hot" : score >= 50 ? "warm" : "cold",
    status: "to_call", last_outcome: null, callback_on: null, notes: "",
    zip: address.match(/(\d{5}), USA$/)[1],
    hours: HOURS,
  }));
}
