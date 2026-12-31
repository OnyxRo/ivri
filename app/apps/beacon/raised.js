// One "Raised" figure for every Beacon view: the receipts a campaign committee
// reports to OCPF on its own reports. Depository committees (every legislator)
// file bank reports; others file periodic reports. Deposit reports repeat the
// bank numbers, and amended reports replace their originals. Itemized gifts
// are a different, smaller number (unitemized money and transfers are left
// out), so they're only used where the label says "itemized".
const LABEL = "Receipts on OCPF reports";
const SKIP = /deposit|credit card|reimbursement|year-end/i;

// Every report row needed for the totals. db is "" or an attached name like
// "ma_politics." (with the dot). ids is how many cpf_id placeholders to add,
// year adds a report year placeholder, where is any other condition.
function reportsSql(db = "", { ids = 0, year = false, where = "" } = {}) {
  return `select cpf_id, report_year, report_type_description t, receipts_total, expenditures_total, end_balance, end_date
    from ${db}ocpf_reports r where ${ids ? `cpf_id in (${new Array(ids).fill("?").join(",")})` : "1"} ${year ? "and report_year = ?" : ""} ${where ? `and (${where})` : ""}
    and r.report_id not in (select amendment_to_report_id from ${db}ocpf_reports where amendment_to_report_id is not null)`;
}

// rows from reportsSql -> Map(cpf_id -> { raised, spent, balance })
function reportTotals(rows) {
  const by = new Map();
  for (const r of rows) { if (!by.has(r.cpf_id)) by.set(r.cpf_id, []); by.get(r.cpf_id).push(r); }
  const out = new Map();
  for (const [id, list] of by) {
    const bank = list.filter((r) => r.t === "Bank Report");
    const use = bank.length ? bank : list.filter((r) => !SKIP.test(r.t || ""));
    const latest = [...use].sort((a, b) => String(b.end_date || "").localeCompare(String(a.end_date || "")))[0];
    out.set(id, {
      raised: use.reduce((s, r) => s + (r.receipts_total || 0), 0),
      spent: use.reduce((s, r) => s + (r.expenditures_total || 0), 0),
      balance: latest ? parseFloat(latest.end_balance) || null : null,
    });
  }
  return out;
}

module.exports = { LABEL, reportsSql, reportTotals };
