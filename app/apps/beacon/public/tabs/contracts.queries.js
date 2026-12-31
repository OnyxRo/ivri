// State contracts tab: COMMBUYS statewide contracts and open bids
// (ma_contracts.db).
const K = "ma_contracts";

// COMMBUYS lists multi-vendor contracts under a placeholder vendor name
// and a few legacy records under "Conversion Vendor" or "Master Contract Record"
const vendorName = (v) => {
  const s = String(v || "").trim();
  if (/^solicitation enabled$/i.test(s)) return "Multiple vendors";
  if (!s || /^(conversion vendor|master contract record)$/i.test(s)) return "Unnamed vendor";
  return s;
};
// Statewide contract codes lead the description: "MED56 - Pharmaceutical..."
const CATEGORY = {
  MED: "Medical", PRF: "Professional services", ITS: "IT services", ITC: "IT hardware and software", ITT: "Telecom", FAC: "Facilities",
  VEH: "Vehicles", OFF: "Office", FOO: "Food", ENE: "Energy", ENV: "Environmental", CLT: "Clothing", HSP: "Human services",
  GRO: "Groceries", PRN: "Printing", TRD: "Trades", OSD: "Operational services", FLE: "Fleet", CHE: "Chemicals", LAB: "Laboratory",
  PSE: "Public safety equipment", HLS: "Homeland security and public safety", MRO: "Maintenance and repair supplies", EDU: "Education", MAR: "Marketing", SEC: "Security", HLT: "Health", INS: "Insurance", REA: "Real estate", TRA: "Travel",
};
function categoryOf(desc) {
  const m = /^\s*([A-Z]{2,4})\s*\d+/.exec(String(desc || ""));
  if (!m) return { code: null, name: "Other" };
  return { code: m[1], name: CATEGORY[m[1]] || m[1] };
}
// A few bids carry placeholder dates like 2229-12-31
const realDate = (s) => (s && String(s) < "2100" ? String(s) : null);
const today = (args) => String(args?.today || new Date().toISOString()).slice(0, 10);

function contractsAll(d) {
  return d.memo("contracts", () => d.all(`select blanket_id id, bid_id, description, vendor, dollars_spent spent, organization org, status, begin_date begins, end_date ends, url
      from ${K}.contracts`).map((c) => ({ ...c, vendor: vendorName(c.vendor), category: categoryOf(c.description).name, code: categoryOf(c.description).code })));
}

module.exports = {
  id: "contracts",
  label: "State contracts",
  order: 40,
  needs: [K],
  vendorName,
  categoryOf,
  queries: {
    overview(d, args = {}) {
      const t = today(args);
      const all = contractsAll(d);
      const sum = (rows) => rows.reduce((a, c) => a + (c.spent || 0), 0);
      const group = (key) => {
        const m = new Map();
        for (const c of all) {
          const k = c[key];
          const g = m.get(k) || { name: k, n: 0, spent: 0 };
          g.n++; g.spent += c.spent || 0;
          m.set(k, g);
        }
        return [...m.values()].sort((a, b) => b.spent - a.spent);
      };
      const in12 = `${+t.slice(0, 4) + 1}${t.slice(4)}`;
      const ending = all.filter((c) => c.ends && c.ends >= t && c.ends <= in12).sort((a, b) => a.ends.localeCompare(b.ends));
      const bids = d.all(`select bid_id id, organization org, buyer, description, opening_date opens, status, awarded_vendors awarded, url from ${K}.open_bids`)
        .map((b) => ({ ...b, opens: realDate(b.opens) }));
      const upcoming = bids.filter((b) => b.opens && b.opens.slice(0, 10) >= t).sort((a, b) => a.opens.localeCompare(b.opens));
      const byOrg = new Map();
      for (const b of bids) { const g = byOrg.get(b.org) || { name: b.org, n: 0, upcoming: 0 }; g.n++; if (b.opens && b.opens.slice(0, 10) >= t) g.upcoming++; byOrg.set(b.org, g); }
      // Upcoming bid openings by week, the next 10 weeks
      const weeks = [];
      const start = new Date(`${t}T00:00:00Z`);
      for (let i = 0; i < 10; i++) {
        const a = new Date(start.getTime() + i * 7 * 864e5).toISOString().slice(0, 10), b = new Date(start.getTime() + (i + 1) * 7 * 864e5).toISOString().slice(0, 10);
        weeks.push({ week: a, n: upcoming.filter((x) => x.opens.slice(0, 10) >= a && x.opens.slice(0, 10) < b).length });
      }
      return {
        today: t,
        contracts: all.length, vendors: new Set(all.map((c) => c.vendor)).size, spent: sum(all),
        multi: all.filter((c) => c.vendor === "Multiple vendors").length,
        topVendors: group("vendor").slice(0, 25),
        categories: group("category").slice(0, 20),
        agencies: group("org").slice(0, 10),
        topContracts: [...all].sort((a, b) => (b.spent || 0) - (a.spent || 0)).slice(0, 200),
        ending: ending.slice(0, 100), endingCount: ending.length,
        bids: bids.length, upcomingCount: upcoming.length, upcoming: upcoming.slice(0, 150),
        bidOrgs: [...byOrg.values()].sort((a, b) => b.n - a.n).slice(0, 20),
        bidStatus: Object.entries(bids.reduce((m, b) => ((m[b.status || "Unknown"] = (m[b.status || "Unknown"] || 0) + 1), m), {})).map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n),
        weeks,
      };
    },

    // Contracts and bids that match words in the description, vendor, agency or id
    search(d, { text } = {}) {
      const q = String(text || "").trim().toLowerCase();
      if (q.length < 2) return { contracts: [], bids: [] };
      const hit = (...f) => f.some((x) => String(x || "").toLowerCase().includes(q));
      const contracts = contractsAll(d).filter((c) => hit(c.description, c.vendor, c.org, c.id, c.bid_id)).sort((a, b) => (b.spent || 0) - (a.spent || 0)).slice(0, 200);
      const like = `%${q.replace(/[%_]/g, "")}%`;
      const bids = d.all(`select bid_id id, organization org, buyer, description, opening_date opens, status, url from ${K}.open_bids
          where lower(description) like ? or lower(organization) like ? or lower(bid_id) like ? or lower(buyer) like ? order by opening_date desc limit 100`, like, like, like, like)
        .map((b) => ({ ...b, opens: realDate(b.opens) }));
      return { contracts, bids };
    },

    // One contract, other contracts on the same solicitation, and the vendor's others
    contract(d, { id } = {}) {
      const all = contractsAll(d);
      const c = all.find((x) => x.id === String(id));
      if (!c) throw new Error("Contract not found");
      return {
        contract: c,
        sameBid: c.bid_id ? all.filter((x) => x.bid_id === c.bid_id && x.id !== c.id).sort((a, b) => (b.spent || 0) - (a.spent || 0)) : [],
        sameVendor: c.vendor === "Multiple vendors" ? [] : all.filter((x) => x.vendor === c.vendor && x.id !== c.id).sort((a, b) => (b.spent || 0) - (a.spent || 0)),
      };
    },
  },
};
