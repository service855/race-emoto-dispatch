const fork = 'https://cdn.shopify.com/s/files/1/0832/8685/1836/files/sirris-F43-suspension-fork-lateral-1.webp?v=1794221648&width=240';
const pegs = 'https://cdn.shopify.com/s/files/1/0832/8685/1836/files/SIlver_CNC_pegs_sur-ron__19049.webp?v=1794221629&width=240';
const pegBundle = 'https://cdn.shopify.com/s/files/1/0832/8685/1836/files/Black_peg_bundle_Sur-ron__69500.webp?v=1794221653&width=240';
const harness = 'https://cdn.shopify.com/s/files/1/0832/8685/1836/files/SurRon-Harness.webp?v=1794221664&width=240';
const essentials = 'https://cdn.shopify.com/s/files/1/0832/8685/1836/files/4J0A0664__89021.webp?v=1794221686&width=240';
const controller = 'https://cdn.shopify.com/s/files/1/0832/8685/1836/files/black-heat-sink.webp?v=1794221656&width=240';
const triangle = 'https://cdn.shopify.com/s/files/1/0832/8685/1836/files/Black_t.webp?v=1794221645&width=240';
const wheels = 'https://cdn.shopify.com/s/files/1/0832/8685/1836/files/1Race_Spec_custom_wheel_sets__77553.webp?v=1794221659&width=240';
const disc = 'https://cdn.shopify.com/s/files/1/0832/8685/1836/files/4J0A0543__62565.webp?v=1794221691&width=240';
const chain = 'https://cdn.shopify.com/s/files/1/0832/8685/1836/files/4J0A0536__20569.webp?v=1794221687&width=240';

function at(hour, minute) {
  return new Date(Date.UTC(2026, 11, 11, hour, minute, 0)).toISOString();
}

function line(id, title, sku, variant, quantity, image, picked = 0) {
  return { id, title, sku, variant, quantity, image, picked };
}

/**
 * Realistic Race E-Moto catalogue orders for demo / preview mode.
 * Customer labels are a first name and initial. No street, suburb, or city is stored.
 */
export function demoOrders() {
  return [
    {
      id: 'demo-1842',
      name: '#1842',
      customer_name: 'Jordan K.',
      state: 'unfulfilled',
      carrier: null,
      tracking_number: null,
      weight_grams: 9100,
      length_mm: 800,
      width_mm: 280,
      height_mm: 220,
      attention_note: null,
      label_queued_at: null,
      fulfilled_at: null,
      created_at: at(0, 15),
      express: true,
      lines: [
        line('li-1842-1', 'Sirris F43 Fork & R46 Shock Package - Sur-Ron Ultra Bee', 'SQ1541472', 'Trail - Light', 1, fork),
        line('li-1842-2', 'Race Spec CNC Foot Pegs - RFN E5 / E8', 'SQ7542117', 'RED', 1, pegs),
      ],
    },
    {
      id: 'demo-1843',
      name: '#1843',
      customer_name: 'Sam T.',
      state: 'picking',
      carrier: 'auspost',
      tracking_number: null,
      weight_grams: 1400,
      length_mm: 320,
      width_mm: 220,
      height_mm: 120,
      attention_note: null,
      label_queued_at: null,
      fulfilled_at: null,
      created_at: at(0, 40),
      hold_kind: 'paused',
      hold_reason: 'Paused while the harness is double-checked.',
      hold_until: '2026-12-18',
      hold_by: 'Alex',
      hold_at: at(0, 50),
      lines: [
        line('li-1843-1', 'Ultimate Grip CNC Foot Pegs & Brace Bundle - Sur-Ron Light Bee X', 'SQ7566605', 'BLUE', 1, pegBundle, 1),
        line('li-1843-2', 'X-9000 Controller Harness - Sur-Ron Light Bee X', 'SQ5723062', '', 1, harness, 0),
      ],
    },
    {
      id: 'demo-1844',
      name: '#1844',
      customer_name: 'Riley M.',
      state: 'packed',
      carrier: 'auspost',
      tracking_number: null,
      weight_grams: 2400,
      length_mm: 400,
      width_mm: 300,
      height_mm: 160,
      attention_note: null,
      label_queued_at: null,
      fulfilled_at: null,
      created_at: at(1, 5),
      photo: 'parcel-packed.jpg',
      lines: [
        line('li-1844-1', 'Race Spec Essentials Pro Pack - Sur-Ron Light Bee X', 'SQ7171828', 'RED', 1, essentials, 1),
      ],
    },
    {
      id: 'demo-1845',
      name: '#1845',
      customer_name: 'Casey L.',
      state: 'label_ready',
      carrier: 'auspost',
      tracking_number: 'AP123456789AU',
      weight_grams: 3200,
      length_mm: 360,
      width_mm: 280,
      height_mm: 140,
      attention_note: null,
      label_queued_at: at(1, 30),
      fulfilled_at: null,
      created_at: at(1, 20),
      photo: 'parcel-controller.jpg',
      queued: true,
      lines: [
        line('li-1845-1', 'EBMX V2 X-9000 Controller Kit with SW102 Display (Harness Sold Separately)', 'SQ4545341', 'Black', 1, controller, 1),
      ],
    },
    {
      id: 'demo-1846',
      name: '#1846',
      customer_name: 'Morgan P.',
      state: 'needs_attention',
      carrier: 'sendle',
      tracking_number: null,
      weight_grams: 900,
      length_mm: 280,
      width_mm: 180,
      height_mm: 80,
      attention_note: 'Parcel photo is too blurry to lodge. Retake it before printing the label.',
      label_queued_at: null,
      fulfilled_at: null,
      created_at: at(1, 50),
      hold_kind: 'backordered',
      hold_reason: 'Rear triangle is on backorder',
      hold_until: '2026-12-20',
      hold_by: 'Lincoln',
      hold_at: at(1, 55),
      photo: 'parcel-triangle.jpg',
      lines: [
        line('li-1846-1', 'Sirris Rear Triangle - Sur-Ron Ultra Bee', 'SQ4183086', 'Yellow', 1, triangle, 1),
      ],
    },
    {
      id: 'demo-1847',
      name: '#1847',
      customer_name: 'Harper J.',
      state: 'dispatched',
      carrier: 'sendle',
      tracking_number: 'SEN445566778',
      weight_grams: 7800,
      length_mm: 720,
      width_mm: 720,
      height_mm: 280,
      attention_note: null,
      label_queued_at: at(2, 10),
      fulfilled_at: at(2, 40),
      created_at: at(2, 0),
      photo: 'parcel-wheels.jpg',
      lines: [
        line('li-1847-1', 'Race Spec Pro Wheel Set (Front & Rear) - Sur-Ron Light Bee X', 'SQ3716430', 'F 21 x 1.6 R 18 x 1.85 / BLACK HUBS', 1, wheels, 1),
      ],
    },
    {
      id: 'demo-1848',
      name: '#1848',
      customer_name: 'Taylor S.',
      state: 'unfulfilled',
      carrier: null,
      tracking_number: null,
      weight_grams: 700,
      length_mm: 260,
      width_mm: 180,
      height_mm: 80,
      attention_note: null,
      label_queued_at: null,
      fulfilled_at: null,
      created_at: at(2, 55),
      lines: [
        line('li-1848-1', 'Pro Disc Guard - Sur-Ron Light Bee X', 'SQ6844578', 'BLACK', 2, disc),
        line('li-1848-2', 'CNC Aluminium Chain Adjuster - Sur-Ron Light Bee X', 'SQ4773456', 'RED', 1, chain),
      ],
    },
    {
      id: 'demo-1849',
      name: '#1849',
      customer_name: 'Quinn P.',
      state: 'unfulfilled',
      carrier: 'auspost',
      tracking_number: null,
      weight_grams: 450,
      length_mm: 220,
      width_mm: 140,
      height_mm: 60,
      attention_note: null,
      label_queued_at: null,
      fulfilled_at: null,
      created_at: at(3, 5),
      payment_status: 'pending',
      lines: [
        line('li-1849-1', 'CNC Aluminium Chain Adjuster - Sur-Ron Light Bee X', 'SQ4773456', 'RED', 1, chain),
      ],
    },
  ];
}
