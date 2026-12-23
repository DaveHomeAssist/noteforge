// Two linked collections with every kind of computed column, for the browser suites.
export const seedEquipment = (page) =>
  page.evaluate(async () => {
    const { db } = window.app;
    const note = (title, content, parentId = null) => db.createNote({ title, content, parentId }).id;
    const racks = note(
      'Racks',
      `---
noteforge_collection: true
collection_schema:
  - name: Location
    type: text
  - name: Gear
    type: relation
    target: "[[Equipment]]"
    inverse: Rack
  - name: Total value
    type: rollup
    rollup: { relation: Gear, property: Value, aggregation: sum }
---
`,
    );
    note('FOH rack', '---\nLocation: House\n---\n', racks);
    note('Stage rack', '---\nLocation: Stage left\n---\n', racks);
    const equipment = note(
      'Equipment',
      `---
noteforge_collection: true
collection_schema:
  - name: Asset ID
    type: text
  - name: Status
    type: status
    options: [Ready, In use, Repair]
  - name: Unit price
    type: number
  - name: Quantity
    type: number
  - name: Value
    type: formula
    formula: prop("Unit price") * Quantity
  - name: Due
    type: date
  - name: Tested
    type: boolean
  - name: Rack
    type: relation
    target: "[[Racks]]"
collection_defaults:
  Status: Ready
---
`,
    );
    const now = new Date();
    const due = (d) => new Date(Date.UTC(now.getFullYear(), now.getMonth(), d)).toISOString().slice(0, 10);
    const rows = {};
    for (const [title, asset, status, price, quantity, day, tested, rack] of [
      ['Mixer desk', 'A-101', 'Ready', 8200, 1, 5, true, 'FOH rack'],
      ['Laser projector', 'V-201', 'In use', 15400, 2, 12, true, 'Stage rack'],
      ['Wireless kit', 'A-102', 'Repair', 950, 6, 20, false, 'FOH rack'],
      ['Cable trunk', 'A-103', null, 140, 12, null, false, null],
    ])
      rows[title] = note(
        title,
        `---\nAsset ID: ${asset}\n${status ? `Status: ${status}\n` : ''}Unit price: ${price}\nQuantity: ${quantity}\n${day ? `Due: ${due(day)}\n` : ''}Tested: ${tested}\n${rack ? `Rack:\n  - "[[${rack}]]"\n` : ''}---\n${title} notes.\n`,
        equipment,
      );
    const view = note('By status', '---\nnoteforge_view: board\nview_group: Status\n---\n', equipment);
    note(
      'New camera',
      '---\nnoteforge_template: true\nStatus: Repair\nUnit price: 10\n---\nCheck the lens.\n',
      equipment,
    );
    await db.flush();
    return { racks, equipment, rows, view };
  });

export async function openCollection(page, title) {
  // On tablets and phones the sidebar starts closed.
  await page.evaluate((name) => {
    [...document.querySelectorAll('.collections-nav__item')].find((el) => el.textContent.trim() === name).click();
  }, title);
  await page.locator('#collection-view .cv__toolbar .cv__type').waitFor({ state: 'visible' });
}
export const waitForNav = (page, title) =>
  page.waitForFunction(
    (name) => [...document.querySelectorAll('.collections-nav__item')].some((el) => el.textContent.trim() === name),
    title,
  );
