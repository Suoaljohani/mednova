// Test-only sample data. Production starts empty: nothing here is loaded by the server.
import { today } from '../public/core.mjs';

/** Sample stock: six IV products, one batch each, two of dextrose 5% (MN- station labels). */
export function seedStock() {
  const future = n => {
    let d = new Date(today() + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const items = [
    ['D5', 'Dextrose 5%', 'ديكستروز 5%', '5% · 500 mL', 'IV infusion', 'dextrose5', false, false],
    [
      'D10',
      'Dextrose 10%',
      'ديكستروز 10%',
      '10% · 500 mL',
      'IV infusion',
      'dextrose10',
      true,
      true,
    ],
    [
      'NS',
      'Sodium Chloride 0.9%',
      'كلوريد الصوديوم 0.9%',
      '0.9% · 500 mL',
      'IV infusion',
      'saline',
      false,
      false,
    ],
    ['RL', 'Ringer Lactate', 'رينجر لاكتات', '500 mL', 'IV infusion', 'ringer', false, false],
    [
      'DNS',
      'Dextrose in Normal Saline',
      'ديكستروز في المحلول الملحي',
      '5% + 0.9% · 500 mL',
      'IV infusion',
      'dextrose-saline',
      true,
      false,
    ],
    [
      'PARA',
      'Paracetamol',
      'باراسيتامول',
      '1 g · 100 mL',
      'IV infusion',
      'paracetamol',
      false,
      false,
    ],
  ];
  let out = [];
  for (let [id, name, nameAr, strength, form, img, lasa, highAlert] of items) {
    let add = (suffix, days, quantity) =>
      out.push({
        id: id + '-' + suffix,
        productId: id,
        name,
        nameAr,
        strength,
        form,
        gtin: null,
        lot: 'LOT-' + suffix,
        code: 'MN-' + id + '-' + suffix,
        expiry: future(days),
        quantity,
        location: 'MAIN',
        shelf: 'رف المحاليل · ' + (id === 'PARA' ? 'B2' : 'A1'),
        lasa,
        highAlert,
        approved: true,
        status: 'active',
        image: 'assets/' + img + '.webp',
      });
    add('A', 65, 8);
    if (id === 'D5') add('B', 240, 12);
  }
  return out;
}

export function seedStaff(pins) {
  if (!pins?.hashPin) throw new Error('PIN hashing is required to seed test staff.');
  return [
    ['DEMO-NURSE', 'ممرضة تجريبية', 'nurse', true, false, '2468'],
    ['DEMO-PHARM', 'صيدلي تجريبي', 'pharmacist', true, true, '1357'],
    ['DEMO-TECH', 'فني صيدلية تجريبي', 'technician', false, false, '9024'],
  ].map(([id, name, role, canVerify, canAdmin, pin]) => ({
    id,
    name,
    role,
    canVerify,
    canAdmin,
    badge: 'MNS-' + id,
    pinHash: pins.hashPin(pin),
    active: true,
    failed: 0,
    lockedUntil: 0,
  }));
}
export const seedDepartments = () =>
  [
    ['ER', 'الطوارئ'],
    ['ICU', 'العناية المركزة'],
    ['MED', 'الباطنة'],
    ['SURG', 'الجراحة'],
  ].map(([id, name]) => ({ id, name, active: true }));

/** Reorder levels: dextrose 10% starts below its level so the feature is visible. */
export const seedPar = () => [
  { productId: 'D10', location: 'MAIN', min: 10 },
  { productId: 'D5', location: 'MAIN', min: 6 },
  { productId: 'NS', location: 'MAIN', min: 4 },
];

/** A state with the sample stock, staff, departments and reorder levels. */
export const fixtureState = pins => ({
  stock: seedStock(),
  staff: seedStaff(pins),
  departments: seedDepartments(),
  par: seedPar(),
  sessions: {},
  audit: [],
  serials: {},
});
