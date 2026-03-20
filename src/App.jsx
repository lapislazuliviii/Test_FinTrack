import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { BarChart, Bar, LineChart, Line, PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";

const CATEGORIES = [
  { id: "supplies", label: "Supplies", icon: "📦", color: "#E8A87C" },
  { id: "food", label: "Food & Beverage", icon: "🍽️", color: "#85CDCA" },
  { id: "transport", label: "Transport", icon: "🚗", color: "#D4A5A5" },
  { id: "utilities", label: "Utilities", icon: "💡", color: "#C9B1FF" },
  { id: "services", label: "Services", icon: "🛠️", color: "#FFD93D" },
  { id: "salary", label: "Salary & Wages", icon: "👥", color: "#6BCB77" },
  { id: "rent", label: "Rent & Lease", icon: "🏢", color: "#FF6B6B" },
  { id: "income", label: "Income / Revenue", icon: "💰", color: "#4ECDC4" },
  { id: "other", label: "Other", icon: "📋", color: "#A8A8A8" },
];
const catMap = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));
const SYM = "₱";
const fmtAbs = (a) => `${SYM}${Math.abs(a).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtSigned = (a) => `${a >= 0 ? "+" : "−"}${SYM}${Math.abs(a).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const amtColor = (a) => a >= 0 ? "#4ECDC4" : "#FF6B6B";
const fmtDate = (d) => new Date(d).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" });

/* ═══════════════════════════════════════════════════════════════
   ADAPTIVE MULTI-PASS OCR ENGINE
   Step 1: Quick classify (document type detection)
   Step 2: Specialized extraction (prompt tuned to doc type)
   Step 3: Verification pass (cross-check)
   Step 4: Reconciliation (merge + confidence scoring)
   ═══════════════════════════════════════════════════════════════ */

const CLASSIFY_PROMPT = `Look at this image and classify it. Respond ONLY with JSON (no markdown, no backticks):
{"type":"receipt|handwritten|chat_screenshot|bank_transfer|invoice|other","handwritten":true|false,"item_count_estimate":10,"language":"en|tl|mixed","notes":"brief observation"}`;

const BASE_RULES = `Categories: supplies, food, transport, utilities, services, salary, rent, income, other.
Amounts: NEGATIVE numbers for expenses/spending (e.g. -123.45), POSITIVE for income/earnings/revenue (e.g. 123.45).
Coupons and discounts should be POSITIVE (credits that reduce spending).
Strip barcodes/UPC numbers from descriptions — only keep human-readable product names.
Ignore tax code letters (X, O, N, F, I) at the end of item lines.
Detect the actual currency (USD, PHP, etc.) from context — do not assume PHP.`;

function buildPass1Prompt(docInfo) {
  const isHandwritten = docInfo?.handwritten;
  const docType = docInfo?.type || "other";

  const handwritingExtra = isHandwritten ? `
HANDWRITING-SPECIFIC RULES:
- Read each character very slowly and carefully. Handwritten numbers are often ambiguous.
- Common confusions: 1 vs 7 vs l, 0 vs O vs 6, 5 vs S, 8 vs 3, 4 vs 9, 2 vs Z
- If a number could be read two ways, note BOTH possibilities in raw_text (e.g. "112,523 or 117,523")
- Look for alignment patterns — amounts are usually right-aligned in columns
- Crossed-out or overwritten text should be noted but use the FINAL/corrected value
- Comma placement in numbers: read surrounding items to establish the pattern (thousands vs decimals)
- Underlines, circles, or boxes around numbers often indicate totals or important amounts` : "";

  const receiptExtra = docType === "receipt" ? `
RECEIPT-SPECIFIC RULES:
- The store name is usually at the top in large text
- Look for SUBTOTAL, TAX, TOTAL, CHANGE lines at the bottom
- Item lines often follow: ITEM_NAME [barcode] PRICE [tax_code]
- "VOID" or crossed-out lines should be excluded
- Look for quantity indicators (x2, 2@, QTY 2)` : "";

  const chatExtra = docType === "chat_screenshot" ? `
CHAT/APP SCREENSHOT RULES:
- Look for transaction amounts, reference numbers, dates
- GCash: "You paid" / "You received" indicates direction
- Maya/PayMaya: "Send Money" = expense, "Receive" = income
- Reference numbers are important — always capture them
- Sender/receiver names are the vendor` : "";

  return `You are an expert OCR system specialized in Philippine small business financial documents.
${isHandwritten ? "This appears to be a HANDWRITTEN document — apply extra care to number recognition." : ""}
${docType === "receipt" ? "This is a printed receipt — focus on structured line-item extraction." : ""}
${docType === "chat_screenshot" ? "This is a chat/app screenshot — extract transaction details." : ""}

CAREFULLY extract every single line item. Read character by character for amounts.
Philippine peso amounts may appear as: ₱123.45, P123.45, Php 123.45, 123.45, or just numbers.
Other currencies: $, USD, etc.

For EACH item, assign a confidence level:
- "high": clearly readable, no ambiguity
- "medium": slightly unclear but likely correct
- "low": hard to read, multiple possible interpretations
${handwritingExtra}${receiptExtra}${chatExtra}

Respond ONLY with JSON (no markdown, no backticks):
{
  "document_title": "Brief description",
  "document_type": "${docType}",
  "date": "YYYY-MM-DD or null",
  "vendor": "Store or person name if visible",
  "items": [
    { "description": "Item name", "amount": -123.45, "category": "food", "confidence": "high", "raw_text": "original text as seen" }
  ],
  "subtotal": null,
  "tax": null,
  "total": -123.45,
  "suggested_category": "food",
  "currency_detected": "PHP",
  "reference_number": "ref# or null",
  "notes": "Observations about readability"
}

${BASE_RULES}
Include ALL items. Be precise with decimal places.`;
}

function buildPass2Prompt(docInfo) {
  const isHandwritten = docInfo?.handwritten;
  return `You are a verification OCR system performing an independent second reading of this financial document.
${isHandwritten ? "This is HANDWRITTEN — be extremely careful with every digit. Read each number character by character." : ""}

Focus especially on:
1. The TOTAL amount — read it very carefully, digit by digit
2. Count every line item — make sure none are missed
3. Any tax, service charge, discount, or coupon lines
4. Date and vendor/sender name
5. Reference numbers (GCash, Maya, bank transfers)
${isHandwritten ? "6. Compare your reading against common handwriting ambiguities (1/7, 0/6, 5/S, 4/9, 8/3)" : ""}

Respond ONLY with JSON (no markdown, no backticks):
{
  "document_title": "Brief description",
  "document_type": "${docInfo?.type || "other"}",
  "date": "YYYY-MM-DD or null",
  "vendor": "Store/person name",
  "items": [
    { "description": "Item name", "amount": -123.45, "category": "food", "raw_text": "original text as seen" }
  ],
  "subtotal": null,
  "tax": null,
  "total": -123.45,
  "suggested_category": "food",
  "currency_detected": "PHP",
  "reference_number": "ref# or null",
  "notes": "Any issues noticed"
}

${BASE_RULES}`;
}

async function callOCR(base64, mimeType, prompt, retries = 2) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch("/api/ocr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-sonnet-4-20250514",
          max_tokens: 4096,
          messages: [{
            role: "user",
            content: [
              { type: "image", source: { type: "base64", media_type: mimeType, data: base64 } },
              { type: "text", text: prompt },
            ],
          }],
        }),
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        if (res.status === 429) {
          if (attempt < retries) { await new Promise((r) => setTimeout(r, 2000 * (attempt + 1))); continue; }
          throw new Error("Rate limited — please wait a moment and try again.");
        }
        if (res.status === 413 || errBody.includes("too large")) throw new Error("Image is too large. Try a smaller or compressed image.");
        if (res.status === 401 || res.status === 403) throw new Error("Authentication error. Please refresh the page and try again.");
        throw new Error(`API error (${res.status}): ${errBody.slice(0, 120)}`);
      }

      const data = await res.json();
      if (data.error) throw new Error(data.error.message || "API returned an error.");

      const text = data.content?.map((b) => (b.type === "text" ? b.text : "")).join("") || "";
      if (!text.trim()) {
        if (attempt < retries) { await new Promise((r) => setTimeout(r, 1000)); continue; }
        throw new Error("The AI could not read this image. Try a clearer photo with better lighting.");
      }

      const cleaned = text.replace(/```json|```/g, "").trim();
      try {
        return JSON.parse(cleaned);
      } catch (parseErr) {
        if (attempt < retries) { await new Promise((r) => setTimeout(r, 1000)); continue; }
        console.error("OCR response was not valid JSON:", cleaned.slice(0, 300));
        throw new Error("Could not parse scan results. The image may be too blurry — try retaking the photo.");
      }
    } catch (e) {
      if (attempt === retries) throw e;
      if (e.message.includes("too large") || e.message.includes("Authentication")) throw e;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
}

function reconcile(pass1, pass2) {
  const items = [];
  const p1Items = pass1.items || [];
  const p2Items = pass2.items || [];
  const warnings = [];

  // Match items between passes by description similarity & amount
  const used2 = new Set();

  for (let i = 0; i < p1Items.length; i++) {
    const it1 = p1Items[i];
    let bestMatch = null;
    let bestScore = 0;

    for (let j = 0; j < p2Items.length; j++) {
      if (used2.has(j)) continue;
      const it2 = p2Items[j];
      // Score: amount match is most important
      let score = 0;
      if (Math.abs(it1.amount - it2.amount) < 0.01) score += 50;
      else if (Math.abs(it1.amount - it2.amount) < 1) score += 30;
      else if (Math.abs(it1.amount - it2.amount) / Math.max(Math.abs(it1.amount), 1) < 0.1) score += 15;
      // Description similarity (simple word overlap)
      const w1 = (it1.description || "").toLowerCase().split(/\s+/);
      const w2 = (it2.description || "").toLowerCase().split(/\s+/);
      const overlap = w1.filter((w) => w2.includes(w)).length;
      score += overlap * 10;
      if (score > bestScore) { bestScore = score; bestMatch = j; }
    }

    let confidence = it1.confidence || "medium";
    let amountDiscrepancy = false;

    if (bestMatch !== null && bestScore >= 30) {
      used2.add(bestMatch);
      const it2 = p2Items[bestMatch];
      // Cross-check amounts
      if (Math.abs(it1.amount - it2.amount) < 0.01) {
        // Both passes agree — boost confidence
        if (confidence === "medium") confidence = "high";
      } else {
        // Amounts differ — flag it
        amountDiscrepancy = true;
        confidence = "low";
        warnings.push(`"${it1.description}": Pass 1 read ${fmtSigned(it1.amount)}, Pass 2 read ${fmtSigned(it2.amount)}`);
      }
    } else {
      // Item only found in pass 1 — lower confidence
      if (confidence === "high") confidence = "medium";
      warnings.push(`"${it1.description}" was only detected in one scan pass`);
    }

    items.push({
      description: it1.description,
      amount: it1.amount,
      category: it1.category || pass1.suggested_category || "other",
      confidence,
      raw_text: it1.raw_text || "",
      amountDiscrepancy,
      pass2Amount: bestMatch !== null ? p2Items[bestMatch]?.amount : null,
    });
  }

  // Items only in pass 2 (missed by pass 1)
  for (let j = 0; j < p2Items.length; j++) {
    if (used2.has(j)) continue;
    const it2 = p2Items[j];
    items.push({
      description: it2.description,
      amount: it2.amount,
      category: it2.category || pass2.suggested_category || "other",
      confidence: "low",
      raw_text: it2.raw_text || "",
      amountDiscrepancy: false,
      pass2Amount: it2.amount,
      pass2Only: true,
    });
    warnings.push(`"${it2.description}" was only detected in verification pass`);
  }

  // Total cross-check
  const p1Total = pass1.total || 0;
  const p2Total = pass2.total || 0;
  const sumItems = items.reduce((s, i) => s + i.amount, 0);
  let totalConfidence = "high";
  const totalWarnings = [];

  if (Math.abs(p1Total - p2Total) > 0.5) {
    totalConfidence = "low";
    totalWarnings.push(`Total mismatch: Pass 1 = ${fmtSigned(p1Total)}, Pass 2 = ${fmtSigned(p2Total)}`);
  }
  if (Math.abs(sumItems - p1Total) > 1 && p1Total !== 0) {
    totalWarnings.push(`Items sum (${fmtSigned(sumItems)}) ≠ stated total (${fmtSigned(p1Total)}). Tax/discount may be missing.`);
  }

  // Overall verification score
  const highCount = items.filter((i) => i.confidence === "high").length;
  const total = items.length || 1;
  const verificationScore = Math.round((highCount / total) * 100);

  return {
    document_title: pass1.document_title || pass2.document_title || "Scanned Document",
    document_type: pass1.document_type || pass2.document_type || "other",
    date: pass1.date || pass2.date,
    vendor: pass1.vendor || pass2.vendor,
    items,
    total: p1Total,
    totalConfidence,
    suggested_category: pass1.suggested_category || pass2.suggested_category || "other",
    currency_detected: pass1.currency_detected || "PHP",
    reference_number: pass1.reference_number || pass2.reference_number,
    notes: [pass1.notes, pass2.notes].filter(Boolean).join(" | "),
    warnings: [...totalWarnings, ...warnings],
    verificationScore,
    tax: pass1.tax || pass2.tax,
    subtotal: pass1.subtotal || pass2.subtotal,
  };
}

async function multiPassOCR(base64, mimeType, onProgress) {
  // Step 1: Quick classify
  onProgress("classify");
  let docInfo = { type: "other", handwritten: false };
  try {
    docInfo = await callOCR(base64, mimeType, CLASSIFY_PROMPT, 1);
  } catch (e) {
    console.warn("Classify failed, using defaults:", e.message);
  }
  onProgress("classifyDone");

  // Step 2: Specialized extraction
  onProgress("pass1");
  const pass1Prompt = buildPass1Prompt(docInfo);
  const pass1 = await callOCR(base64, mimeType, pass1Prompt);

  // Step 3: Verification
  let pass2 = null;
  onProgress("pass2");
  try {
    const pass2Prompt = buildPass2Prompt(docInfo);
    pass2 = await callOCR(base64, mimeType, pass2Prompt);
  } catch (e) {
    console.warn("Pass 2 failed, using pass 1 only:", e.message);
  }

  // Step 4: Reconcile
  onProgress("reconcile");
  if (pass2) {
    const result = reconcile(pass1, pass2);
    result.document_type = docInfo.type || result.document_type;
    onProgress("done");
    return result;
  }

  const items = (pass1.items || []).map((it) => ({
    ...it,
    category: it.category || pass1.suggested_category || "other",
    confidence: it.confidence || "medium",
    raw_text: it.raw_text || "",
    amountDiscrepancy: false,
    pass2Amount: null,
  }));
  const highCount = items.filter((i) => i.confidence === "high").length;
  onProgress("done");
  return {
    document_title: pass1.document_title || "Scanned Document",
    document_type: docInfo.type || pass1.document_type || "other",
    date: pass1.date,
    vendor: pass1.vendor,
    items,
    total: pass1.total || items.reduce((s, i) => s + i.amount, 0),
    totalConfidence: "medium",
    suggested_category: pass1.suggested_category || "other",
    currency_detected: pass1.currency_detected || "PHP",
    reference_number: pass1.reference_number,
    notes: pass1.notes || "",
    warnings: ["Verification pass failed — results from single scan only"],
    verificationScore: Math.round((highCount / (items.length || 1)) * 50),
    tax: pass1.tax,
    subtotal: pass1.subtotal,
  };
}

/* ═══════════════════════════════════════════════════════════════ */

function useStorage() {
  const [entries, setEntries] = useState([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    try {
      const stored = localStorage.getItem("fintrack-ledger-entries");
      if (stored) setEntries(JSON.parse(stored));
    } catch (e) { /* */ }
    setLoaded(true);
  }, []);
  const save = useCallback((next) => {
    setEntries(next);
    try { localStorage.setItem("fintrack-ledger-entries", JSON.stringify(next)); } catch (e) { /* */ }
  }, []);
  return { entries, save, loaded };
}

/* ─── Reusable UI ─── */

const CONF_STYLES = {
  high:   { bg: "#6BCB7722", color: "#6BCB77", icon: "✓", label: "High" },
  medium: { bg: "#FFD93D22", color: "#FFD93D", icon: "~", label: "Medium" },
  low:    { bg: "#FF6B6B22", color: "#FF6B6B", icon: "!", label: "Low" },
};

function ConfBadge({ level, showLabel }) {
  const s = CONF_STYLES[level] || CONF_STYLES.medium;
  return (
    <span title={`Confidence: ${s.label}`} style={{
      display: "inline-flex", alignItems: "center", gap: 3, padding: showLabel ? "2px 8px" : "2px 5px",
      borderRadius: 8, fontSize: 10, fontWeight: 700, background: s.bg, color: s.color, whiteSpace: "nowrap",
    }}>{s.icon}{showLabel ? ` ${s.label}` : ""}</span>
  );
}

function Badge({ cat, selected, onClick }) {
  const c = catMap[cat] || catMap.other;
  return (
    <button onClick={onClick} style={{
      padding: "3px 8px", borderRadius: 14, fontSize: 10,
      fontFamily: "inherit", cursor: onClick ? "pointer" : "default",
      border: selected ? `2px solid ${c.color}` : "1px solid var(--border)",
      background: selected ? c.color + "22" : "var(--surface)",
      color: selected ? c.color : "var(--text-muted)",
      fontWeight: selected ? 700 : 400, transition: "all 0.15s", whiteSpace: "nowrap", lineHeight: 1.4,
    }}>{c.icon} {c.label}</button>
  );
}

function VerificationMeter({ score, itemCount }) {
  const color = score >= 80 ? "#6BCB77" : score >= 50 ? "#FFD93D" : "#FF6B6B";
  return (
    <div style={{ padding: "12px 20px", borderBottom: "1px solid var(--border)", background: "var(--surface-alt)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
        <span style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.2, color: "var(--text-muted)" }}>
          Verification Score
        </span>
        <span style={{ fontSize: 14, fontWeight: 800, color, fontFamily: "var(--font-mono)" }}>{score}%</span>
      </div>
      <div style={{ height: 6, borderRadius: 3, background: "var(--border)", overflow: "hidden" }}>
        <div style={{ height: "100%", width: `${score}%`, background: color, borderRadius: 3, transition: "width 0.8s ease" }} />
      </div>
      <div style={{ fontSize: 10, color: "var(--text-muted)", marginTop: 4 }}>
        {score >= 80 ? "Both scan passes agree on most items" : score >= 50 ? "Some discrepancies found — review flagged items" : "Significant discrepancies — careful review needed"}
        {" · "}{itemCount} item{itemCount !== 1 ? "s" : ""} cross-checked
      </div>
    </div>
  );
}

function Stepper({ activeStep }) {
  const steps = ["Verify", "Edit & Categorize"];
  return (
    <div style={{
      display: "flex", alignItems: "center", gap: 0, padding: "12px 20px",
      borderBottom: "1px solid var(--border)", background: "var(--surface-alt)",
    }}>
      {steps.map((label, i) => (
        <div key={label} style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {i > 0 && <div style={{ width: 32, height: 1, background: i <= activeStep ? "var(--accent)" : "var(--border)", margin: "0 6px" }} />}
          <div style={{
            width: 22, height: 22, borderRadius: "50%", fontSize: 11, fontWeight: 700,
            display: "flex", alignItems: "center", justifyContent: "center",
            background: i <= activeStep ? "var(--accent)" : "var(--border)",
            color: i <= activeStep ? "#0F1117" : "var(--text-muted)",
          }}>{i < activeStep ? "✓" : i + 1}</div>
          <span style={{ fontSize: 12, fontWeight: i === activeStep ? 700 : 400, color: i === activeStep ? "var(--text)" : i < activeStep ? "var(--accent)" : "var(--text-muted)" }}>
            {label}
          </span>
        </div>
      ))}
    </div>
  );
}

/* ─── Progress Indicator ─── */

function ScanProgress({ phase }) {
  const phases = [
    { id: "classify", label: "Detecting document type", icon: "📋" },
    { id: "pass1", label: "Extracting with tuned scan", icon: "🔍" },
    { id: "pass2", label: "Verification scan — cross-checking", icon: "🔁" },
    { id: "reconcile", label: "Reconciling results", icon: "⚖️" },
  ];
  const activeIdx = phases.findIndex((p) => p.id === phase);
  const classifyDone = phase === "classifyDone" || activeIdx > 0;

  return (
    <div style={{
      background: "var(--surface)", borderRadius: 16, border: "1px solid var(--border)",
      padding: "28px 24px", animation: "slideUp 0.3s ease",
    }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)", marginBottom: 16, textAlign: "center" }}>
        Adaptive Multi-Pass Scan
      </div>
      {phases.map((p, i) => {
        const effIdx = phase === "classifyDone" ? 1 : activeIdx;
        const isActive = i === effIdx;
        const isDone = i < effIdx;
        return (
          <div key={p.id} style={{
            display: "flex", alignItems: "center", gap: 12, padding: "10px 0",
            opacity: isDone ? 0.5 : isActive ? 1 : 0.3,
            transition: "opacity 0.3s",
          }}>
            <div style={{
              width: 30, height: 30, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center",
              fontSize: 14, background: isDone ? "#6BCB7722" : isActive ? "var(--accent)" + "33" : "var(--border)",
              border: isActive ? "2px solid var(--accent)" : "none",
            }}>{isDone ? "✓" : p.icon}</div>
            <div>
              <div style={{ fontSize: 13, fontWeight: isActive ? 700 : 400, color: isActive ? "var(--text)" : "var(--text-muted)" }}>
                {p.label}
              </div>
            </div>
            {isActive && (
              <div style={{
                marginLeft: "auto", width: 16, height: 16, border: "2px solid var(--accent)",
                borderTopColor: "transparent", borderRadius: "50%", animation: "spin 0.8s linear infinite",
              }} />
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ─── STEP 1: Verified Preview ─── */

function ScanPreview({ result, thumb, onEdit, onDiscard }) {
  const total = (result.items || []).reduce((s, i) => s + i.amount, 0);
  const lowCount = (result.items || []).filter((i) => i.confidence === "low").length;

  return (
    <div style={{
      background: "var(--surface)", borderRadius: 16, border: "1px solid var(--border)",
      overflow: "hidden", animation: "slideUp 0.4s ease",
    }}>
      <Stepper activeStep={0} />
      <VerificationMeter score={result.verificationScore || 0} itemCount={(result.items || []).length} />

      {/* Header */}
      <div style={{ display: "flex", gap: 14, padding: "16px 20px", borderBottom: "1px solid var(--border)" }}>
        {thumb && (
          <img src={thumb} alt="" style={{ width: 72, height: 90, objectFit: "cover", borderRadius: 10, border: "1px solid var(--border)", flexShrink: 0 }} />
        )}
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 700, fontSize: 16, color: "var(--text)", marginBottom: 2 }}>
            {result.document_title}
          </div>
          {result.vendor && <div style={{ fontSize: 12, color: "var(--accent)", marginBottom: 2 }}>{result.vendor}</div>}
          <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 6 }}>
            {result.date ? fmtDate(result.date) : "Date not detected"}
            {result.document_type && result.document_type !== "other" ? ` · ${result.document_type.replace("_", " ")}` : ""}
            {result.reference_number ? ` · Ref: ${result.reference_number}` : ""}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ fontSize: 22, fontWeight: 800, color: amtColor(total), fontFamily: "var(--font-mono)" }}>{fmtSigned(total)}</span>
            {result.totalConfidence && <ConfBadge level={result.totalConfidence} showLabel />}
          </div>
        </div>
      </div>

      {/* Warnings */}
      {(result.warnings || []).length > 0 && (
        <div style={{ padding: "10px 20px", borderBottom: "1px solid var(--border)", background: "#FF6B6B08" }}>
          <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, color: "#FF6B6B", marginBottom: 6 }}>
            ⚠ Verification Flags ({result.warnings.length})
          </div>
          {result.warnings.map((w, i) => (
            <div key={i} style={{ fontSize: 11, color: "#FF6B6B", padding: "3px 0", lineHeight: 1.4 }}>• {w}</div>
          ))}
        </div>
      )}

      {result.notes && (
        <div style={{ padding: "8px 20px", fontSize: 11, color: "var(--text-muted)", background: "#E8A87C08", borderBottom: "1px solid var(--border)", fontStyle: "italic" }}>
          ℹ️ {result.notes}
        </div>
      )}

      {/* Item list with confidence */}
      <div style={{ padding: "14px 20px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 10 }}>
          <span style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.4, color: "var(--text-muted)" }}>
            Extracted Items ({(result.items || []).length})
          </span>
          {lowCount > 0 && (
            <span style={{ fontSize: 10, fontWeight: 600, color: "#FF6B6B" }}>
              {lowCount} need{lowCount !== 1 ? "" : "s"} review
            </span>
          )}
        </div>
        {(result.items || []).map((item, idx) => {
          const c = catMap[item.category] || catMap.other;
          const isLow = item.confidence === "low";
          return (
            <div key={idx} style={{
              display: "flex", alignItems: "center", gap: 10, padding: "9px 8px", borderRadius: 8, marginBottom: 2,
              background: isLow ? "#FF6B6B08" : "transparent",
              borderLeft: isLow ? "3px solid #FF6B6B44" : "3px solid transparent",
              borderBottom: idx < result.items.length - 1 ? "1px solid var(--border)" : "none",
            }}>
              <span style={{
                width: 28, height: 28, borderRadius: 7, display: "flex", alignItems: "center",
                justifyContent: "center", fontSize: 13, background: c.color + "18", flexShrink: 0,
              }}>{c.icon}</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                  <span style={{ fontSize: 13, color: "var(--text)", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {item.description}
                  </span>
                  <ConfBadge level={item.confidence} />
                </div>
                <div style={{ fontSize: 10, color: c.color, fontWeight: 600, marginTop: 1 }}>
                  {c.label}
                  {item.amountDiscrepancy && item.pass2Amount != null && (
                    <span style={{ color: "#FF6B6B", marginLeft: 6 }}>
                      (Pass 2 read {fmtSigned(item.pass2Amount)})
                    </span>
                  )}
                  {item.pass2Only && <span style={{ color: "#FF6B6B", marginLeft: 6 }}>(only in verification pass)</span>}
                </div>
              </div>
              <div style={{
                fontSize: 13, fontWeight: 700, fontFamily: "var(--font-mono)", flexShrink: 0,
                color: amtColor(item.amount),
              }}>{fmtSigned(item.amount)}</div>
            </div>
          );
        })}
      </div>

      {/* Actions */}
      <div style={{ padding: "14px 20px", borderTop: "1px solid var(--border)", display: "flex", gap: 10, justifyContent: "flex-end" }}>
        <button onClick={onDiscard} style={{
          padding: "10px 20px", borderRadius: 10, border: "1px solid var(--border)",
          background: "var(--surface)", color: "var(--text-muted)", cursor: "pointer", fontSize: 13, fontFamily: "inherit", fontWeight: 600,
        }}>Discard</button>
        <button onClick={onEdit} style={{
          padding: "10px 24px", borderRadius: 10, border: "none",
          background: "var(--accent)", color: "#0F1117", cursor: "pointer", fontSize: 13, fontFamily: "inherit", fontWeight: 700,
        }}>{lowCount > 0 ? `Review ${lowCount} Flagged →` : "Edit & Categorize →"}</button>
      </div>
    </div>
  );
}

/* ─── STEP 2: Editor ─── */

function ScanEditor({ result, thumb, onConfirm, onBack }) {
  const [title, setTitle] = useState(result.document_title || "");
  const [date, setDate] = useState(result.date || new Date().toISOString().slice(0, 10));
  const [docCategory, setDocCategory] = useState(result.suggested_category || "other");
  const [items, setItems] = useState(
    (result.items || []).map((it, i) => ({ ...it, _id: i }))
  );
  // Auto-expand first low-confidence item
  const firstLow = items.findIndex((i) => i.confidence === "low");
  const [expandedIdx, setExpandedIdx] = useState(firstLow >= 0 ? firstLow : null);
  const total = items.reduce((s, i) => s + i.amount, 0);

  const update = (idx, field, val) => {
    const c = [...items];
    c[idx] = { ...c[idx], [field]: field === "amount" ? parseFloat(val) || 0 : val };
    // If user edits a low-confidence item, bump it to medium (user-verified)
    if (field === "amount" || field === "description") c[idx].confidence = c[idx].confidence === "low" ? "medium" : c[idx].confidence;
    setItems(c);
  };
  const remove = (idx) => { setItems(items.filter((_, i) => i !== idx)); if (expandedIdx === idx) setExpandedIdx(null); };
  const add = () => {
    const newId = items.length ? Math.max(...items.map((i) => i._id)) + 1 : 0;
    setItems([...items, { _id: newId, description: "New item", amount: 0, category: docCategory, confidence: "high" }]);
    setExpandedIdx(items.length);
  };
  const applyToAll = (catId) => { setDocCategory(catId); setItems(items.map((it) => ({ ...it, category: catId }))); };
  const acceptPass2 = (idx) => {
    if (items[idx]?.pass2Amount != null) {
      const c = [...items];
      c[idx] = { ...c[idx], amount: c[idx].pass2Amount, amountDiscrepancy: false, confidence: "medium" };
      setItems(c);
    }
  };

  return (
    <div style={{
      background: "var(--surface)", borderRadius: 16, border: "1px solid var(--border)",
      overflow: "hidden", animation: "slideUp 0.35s ease",
    }}>
      <Stepper activeStep={1} />

      {/* Meta */}
      <div style={{ padding: "16px 20px", borderBottom: "1px solid var(--border)" }}>
        <div style={{ display: "flex", gap: 10, marginBottom: 10 }}>
          {thumb && <img src={thumb} alt="" style={{ width: 44, height: 44, objectFit: "cover", borderRadius: 8, border: "1px solid var(--border)" }} />}
          <div style={{ flex: 1 }}>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Document title"
              style={{ width: "100%", padding: "6px 10px", borderRadius: 8, border: "1px solid var(--border)", fontSize: 14, fontWeight: 700, fontFamily: "inherit", background: "var(--bg)", color: "var(--text)" }} />
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
              style={{ marginTop: 6, padding: "4px 10px", borderRadius: 8, border: "1px solid var(--border)", fontSize: 12, fontFamily: "inherit", background: "var(--bg)", color: "var(--text-muted)" }} />
          </div>
          <div style={{ textAlign: "right", flexShrink: 0 }}>
            <div style={{ fontSize: 10, color: "var(--text-muted)", marginBottom: 2 }}>Total</div>
            <div style={{ fontSize: 20, fontWeight: 800, color: amtColor(total), fontFamily: "var(--font-mono)" }}>{fmtSigned(total)}</div>
          </div>
        </div>
        <div style={{ marginTop: 6 }}>
          <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.2, color: "var(--text-muted)", marginBottom: 6 }}>Apply category to all items</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
            {CATEGORIES.map((cat) => <Badge key={cat.id} cat={cat.id} selected={docCategory === cat.id} onClick={() => applyToAll(cat.id)} />)}
          </div>
        </div>
      </div>

      {/* Items */}
      <div style={{ padding: "14px 20px" }}>
        <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.4, color: "var(--text-muted)", marginBottom: 10 }}>
          Line Items — flagged items expanded for review
        </div>

        {items.map((item, idx) => {
          const expanded = expandedIdx === idx;
          const c = catMap[item.category] || catMap.other;
          const isLow = item.confidence === "low";
          return (
            <div key={item._id} style={{
              borderRadius: 10, marginBottom: 6,
              border: isLow ? "1.5px solid #FF6B6B44" : expanded ? `1.5px solid ${c.color}44` : "1px solid var(--border)",
              background: expanded ? "var(--surface-hover)" : isLow ? "#FF6B6B06" : "var(--surface)",
              transition: "all 0.2s", overflow: "hidden",
            }}>
              <div onClick={() => setExpandedIdx(expanded ? null : idx)}
                style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", cursor: "pointer" }}>
                <span style={{
                  width: 28, height: 28, borderRadius: 7, display: "flex", alignItems: "center",
                  justifyContent: "center", fontSize: 13, background: c.color + "18", flexShrink: 0,
                }}>{c.icon}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <span style={{ fontSize: 13, color: "var(--text)", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.description}</span>
                    <ConfBadge level={item.confidence} />
                  </div>
                  <div style={{ fontSize: 10, color: c.color, fontWeight: 600, marginTop: 1 }}>{c.label}</div>
                </div>
                <div style={{ fontSize: 13, fontWeight: 700, fontFamily: "var(--font-mono)", flexShrink: 0, color: amtColor(item.amount) }}>
                  {fmtSigned(item.amount)}
                </div>
                <span style={{ fontSize: 10, color: "var(--text-muted)", transform: expanded ? "rotate(180deg)" : "none", transition: "transform 0.2s" }}>▼</span>
              </div>

              {expanded && (
                <div style={{ padding: "0 12px 12px", animation: "fadeIn 0.2s ease" }}>
                  {/* Discrepancy banner */}
                  {item.amountDiscrepancy && item.pass2Amount != null && (
                    <div style={{
                      padding: "8px 10px", borderRadius: 8, marginBottom: 8,
                      background: "#FF6B6B12", border: "1px solid #FF6B6B33", fontSize: 12,
                    }}>
                      <div style={{ color: "#FF6B6B", fontWeight: 700, marginBottom: 4 }}>⚠ Amount Discrepancy</div>
                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <span style={{ color: "var(--text-muted)" }}>Pass 1: <strong style={{ color: amtColor(item.amount) }}>{fmtSigned(item.amount)}</strong></span>
                        <span style={{ color: "var(--text-muted)" }}>Pass 2: <strong style={{ color: amtColor(item.pass2Amount) }}>{fmtSigned(item.pass2Amount)}</strong></span>
                        <button onClick={() => acceptPass2(idx)} style={{
                          padding: "3px 10px", borderRadius: 6, border: "1px solid #FFD93D55",
                          background: "#FFD93D18", color: "#FFD93D", cursor: "pointer", fontSize: 11, fontFamily: "inherit", fontWeight: 600,
                        }}>Use Pass 2 value</button>
                      </div>
                    </div>
                  )}

                  {item.raw_text && (
                    <div style={{ fontSize: 10, color: "var(--text-muted)", marginBottom: 6, fontStyle: "italic", padding: "4px 8px", background: "var(--bg)", borderRadius: 6 }}>
                      Raw: "{item.raw_text}"
                    </div>
                  )}

                  <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                    <input value={item.description} onChange={(e) => update(idx, "description", e.target.value)}
                      style={{ flex: 1, padding: "6px 10px", borderRadius: 8, border: "1px solid var(--border)", fontSize: 13, fontFamily: "inherit", background: "var(--bg)", color: "var(--text)" }} />
                    <input type="number" value={item.amount} onChange={(e) => update(idx, "amount", e.target.value)}
                      style={{ width: 100, padding: "6px 10px", borderRadius: 8, border: "1px solid var(--border)", fontSize: 13, fontFamily: "var(--font-mono)", textAlign: "right", background: "var(--bg)", color: "var(--text)" }} />
                  </div>
                  <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, color: "var(--text-muted)", marginBottom: 6 }}>Item Category</div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 8 }}>
                    {CATEGORIES.map((cat) => <Badge key={cat.id} cat={cat.id} selected={item.category === cat.id} onClick={() => update(idx, "category", cat.id)} />)}
                  </div>
                  <button onClick={() => remove(idx)} style={{
                    padding: "5px 12px", borderRadius: 8, border: "1px solid #FF6B6B33",
                    background: "#FF6B6B12", color: "#FF6B6B", cursor: "pointer", fontSize: 11, fontFamily: "inherit", fontWeight: 600,
                  }}>🗑 Remove</button>
                </div>
              )}
            </div>
          );
        })}
        <button onClick={add} style={{
          width: "100%", padding: "10px", border: "1px dashed var(--border)", borderRadius: 10,
          background: "none", cursor: "pointer", fontSize: 12, color: "var(--text-muted)", marginTop: 4, fontFamily: "inherit",
        }}>+ Add item</button>
      </div>

      <div style={{ padding: "14px 20px", borderTop: "1px solid var(--border)", display: "flex", gap: 10, justifyContent: "space-between" }}>
        <button onClick={onBack} style={{
          padding: "10px 18px", borderRadius: 10, border: "1px solid var(--border)",
          background: "var(--surface)", color: "var(--text-muted)", cursor: "pointer", fontSize: 13, fontFamily: "inherit", fontWeight: 600,
        }}>← Back</button>
        <button onClick={() => onConfirm({
          document_title: title, date, items: items.map(({ _id, pass2Amount, pass2Only, amountDiscrepancy, raw_text, ...rest }) => rest),
          total, category: docCategory,
        })} style={{
          padding: "10px 28px", borderRadius: 10, border: "none",
          background: "var(--accent)", color: "#0F1117", cursor: "pointer", fontSize: 13, fontFamily: "inherit", fontWeight: 700,
        }}>✓ Save to Ledger</button>
      </div>
    </div>
  );
}

/* ─── Manual Entry Form ─── */

function ManualEntryForm({ onConfirm, onCancel }) {
  const [title, setTitle] = useState("");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [docCategory, setDocCategory] = useState("other");
  const [items, setItems] = useState([{ _id: 0, description: "", amount: 0, category: "other" }]);
  const [expandedIdx, setExpandedIdx] = useState(0);
  const total = items.reduce((s, i) => s + i.amount, 0);

  const update = (idx, field, val) => {
    const c = [...items];
    c[idx] = { ...c[idx], [field]: field === "amount" ? parseFloat(val) || 0 : val };
    setItems(c);
  };
  const remove = (idx) => {
    if (items.length <= 1) return;
    setItems(items.filter((_, i) => i !== idx));
    if (expandedIdx === idx) setExpandedIdx(null);
  };
  const add = () => {
    const newId = items.length ? Math.max(...items.map((i) => i._id)) + 1 : 0;
    setItems([...items, { _id: newId, description: "", amount: 0, category: docCategory }]);
    setExpandedIdx(items.length);
  };
  const applyToAll = (catId) => {
    setDocCategory(catId);
    setItems(items.map((it) => ({ ...it, category: catId })));
  };
  const canSave = title.trim() && items.some((i) => i.description.trim());

  return (
    <div style={{
      background: "var(--surface)", borderRadius: 16, border: "1px solid var(--border)",
      overflow: "hidden", animation: "slideUp 0.35s ease",
    }}>
      {/* Header */}
      <div style={{
        padding: "14px 20px", background: "var(--surface-alt)",
        borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 10,
      }}>
        <div style={{
          width: 36, height: 36, borderRadius: 10, display: "flex", alignItems: "center",
          justifyContent: "center", fontSize: 17, background: "var(--accent)" + "22",
        }}>✍️</div>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 700, fontSize: 15, color: "var(--text)" }}>Manual Entry</div>
          <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 1 }}>Add a ledger entry by hand</div>
        </div>
        <div style={{ textAlign: "right", flexShrink: 0 }}>
          <div style={{ fontSize: 9, color: "var(--text-muted)" }}>TOTAL</div>
          <div style={{ fontSize: 18, fontWeight: 800, fontFamily: "var(--font-mono)", color: amtColor(total) }}>{fmtSigned(total)}</div>
        </div>
      </div>

      {/* Document info */}
      <div style={{ padding: "14px 20px", borderBottom: "1px solid var(--border)" }}>
        <div style={{ marginBottom: 10 }}>
          <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, color: "var(--text-muted)", marginBottom: 4 }}>Title</div>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Grocery run, Office supplies, Client payment"
            style={{
              width: "100%", padding: "8px 10px", borderRadius: 8, border: "1px solid var(--border)",
              fontSize: 14, fontWeight: 600, fontFamily: "inherit", background: "var(--bg)", color: "var(--text)",
            }} />
        </div>
        <div style={{ marginBottom: 10 }}>
          <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, color: "var(--text-muted)", marginBottom: 4 }}>Date</div>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
            style={{
              padding: "6px 10px", borderRadius: 8, border: "1px solid var(--border)",
              fontSize: 13, fontFamily: "inherit", background: "var(--bg)", color: "var(--text)",
            }} />
        </div>
        <div>
          <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, color: "var(--text-muted)", marginBottom: 4 }}>Default category</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
            {CATEGORIES.map((cat) => (
              <Badge key={cat.id} cat={cat.id} selected={docCategory === cat.id} onClick={() => applyToAll(cat.id)} />
            ))}
          </div>
        </div>
      </div>

      {/* Line items */}
      <div style={{ padding: "14px 20px" }}>
        <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.4, color: "var(--text-muted)", marginBottom: 10 }}>
          Line Items — tap to expand
        </div>

        <div style={{
          padding: "8px 10px", marginBottom: 10, borderRadius: 8, background: "var(--surface-alt)",
          display: "flex", gap: 12, fontSize: 11, color: "var(--text-muted)",
        }}>
          <span>💡 Use <strong style={{ color: "var(--text)" }}>negative</strong> amounts for spending, <strong style={{ color: "var(--text)" }}>positive</strong> for income</span>
        </div>

        {items.map((item, idx) => {
          const expanded = expandedIdx === idx;
          const c = catMap[item.category] || catMap.other;
          return (
            <div key={item._id} style={{
              borderRadius: 10, marginBottom: 6,
              border: expanded ? `1.5px solid ${c.color}44` : "1px solid var(--border)",
              background: expanded ? "var(--surface-hover)" : "var(--surface)",
              overflow: "hidden", transition: "all 0.2s",
            }}>
              <div onClick={() => setExpandedIdx(expanded ? null : idx)}
                style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", cursor: "pointer" }}>
                <span style={{
                  width: 28, height: 28, borderRadius: 7, display: "flex", alignItems: "center",
                  justifyContent: "center", fontSize: 13, background: c.color + "18", flexShrink: 0,
                }}>{c.icon}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, color: item.description ? "var(--text)" : "var(--text-muted)", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {item.description || "Untitled item"}
                  </div>
                  <div style={{ fontSize: 10, color: c.color, fontWeight: 600, marginTop: 1 }}>{c.label}</div>
                </div>
                <div style={{ fontSize: 13, fontWeight: 700, fontFamily: "var(--font-mono)", flexShrink: 0, color: item.amount !== 0 ? amtColor(item.amount) : "var(--text-muted)" }}>
                  {item.amount !== 0 ? fmtSigned(item.amount) : "₱0.00"}
                </div>
                <span style={{ fontSize: 10, color: "var(--text-muted)", transform: expanded ? "rotate(180deg)" : "none", transition: "transform 0.2s" }}>▼</span>
              </div>

              {expanded && (
                <div style={{ padding: "0 12px 12px", animation: "fadeIn 0.15s ease" }}>
                  <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
                    <input value={item.description} onChange={(e) => update(idx, "description", e.target.value)}
                      placeholder="Item description"
                      style={{
                        flex: 1, padding: "6px 10px", borderRadius: 8, border: "1px solid var(--border)",
                        fontSize: 13, fontFamily: "inherit", background: "var(--bg)", color: "var(--text)",
                      }} />
                    <input type="number" value={item.amount || ""} onChange={(e) => update(idx, "amount", e.target.value)}
                      placeholder="0.00"
                      style={{
                        width: 100, padding: "6px 10px", borderRadius: 8, border: "1px solid var(--border)",
                        fontSize: 13, fontFamily: "var(--font-mono)", textAlign: "right",
                        background: "var(--bg)", color: "var(--text)",
                      }} />
                  </div>
                  <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, color: "var(--text-muted)", marginBottom: 4 }}>Item category</div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 8 }}>
                    {CATEGORIES.map((cat) => (
                      <Badge key={cat.id} cat={cat.id} selected={item.category === cat.id} onClick={() => update(idx, "category", cat.id)} />
                    ))}
                  </div>
                  {items.length > 1 && (
                    <button onClick={() => remove(idx)} style={{
                      padding: "5px 12px", borderRadius: 8, border: "1px solid #FF6B6B33",
                      background: "#FF6B6B12", color: "#FF6B6B", cursor: "pointer", fontSize: 11, fontFamily: "inherit", fontWeight: 600,
                    }}>🗑 Remove</button>
                  )}
                </div>
              )}
            </div>
          );
        })}

        <button onClick={add} style={{
          width: "100%", padding: "10px", border: "1px dashed var(--border)", borderRadius: 10,
          background: "none", cursor: "pointer", fontSize: 12, color: "var(--text-muted)", marginTop: 4, fontFamily: "inherit",
        }}>+ Add another item</button>
      </div>

      {/* Actions */}
      <div style={{
        padding: "14px 20px", borderTop: "1px solid var(--border)",
        display: "flex", gap: 10, justifyContent: "space-between",
      }}>
        <button onClick={onCancel} style={{
          padding: "10px 18px", borderRadius: 10, border: "1px solid var(--border)",
          background: "var(--surface)", color: "var(--text-muted)", cursor: "pointer", fontSize: 13, fontFamily: "inherit", fontWeight: 600,
        }}>Cancel</button>
        <button
          onClick={() => {
            if (!canSave) return;
            onConfirm({
              document_title: title.trim(),
              date,
              category: docCategory,
              items: items.filter((i) => i.description.trim()).map(({ _id, ...rest }) => ({ ...rest, confidence: "high" })),
              total,
            });
          }}
          disabled={!canSave}
          style={{
            padding: "10px 28px", borderRadius: 10, border: "none",
            background: canSave ? "var(--accent)" : "var(--border)", color: canSave ? "#0F1117" : "var(--text-muted)",
            cursor: canSave ? "pointer" : "not-allowed", fontSize: 13, fontFamily: "inherit", fontWeight: 700,
            opacity: canSave ? 1 : 0.6,
          }}
        >✓ Save to Ledger</button>
      </div>
    </div>
  );
}

/* ─── Upload Zone ─── */

function UploadZone({ onFilesSelected }) {
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef(null);
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => { e.preventDefault(); setDragOver(false); const f = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith("image/") || /\.(jpe?g|png|gif|webp|heic|heif|bmp|tiff?)$/i.test(f.name)); if (f.length) onFilesSelected(f); }}
      onClick={() => inputRef.current?.click()}
      style={{
        border: `2px dashed ${dragOver ? "#E8A87C" : "var(--border)"}`,
        borderRadius: 16, padding: "44px 24px", textAlign: "center", cursor: "pointer",
        background: dragOver ? "var(--surface-hover)" : "var(--surface)",
        transition: "all 0.3s ease",
      }}
    >
      <div style={{ fontSize: 44, marginBottom: 10 }}>📸</div>
      <div style={{ fontSize: 15, fontWeight: 700, color: "var(--text)", marginBottom: 4 }}>Upload Financial Documents</div>
      <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.6 }}>Receipts, handwritten ledgers, GCash/Maya screenshots, chat invoices</div>
      <div style={{ marginTop: 12, display: "flex", justifyContent: "center", gap: 6, flexWrap: "wrap" }}>
        {["🧾 Receipts", "✍️ Handwritten", "💬 Chat", "🏦 Bank"].map((t) => (
          <span key={t} style={{ fontSize: 10, padding: "3px 8px", borderRadius: 8, background: "var(--surface-alt)", color: "var(--text-muted)", border: "1px solid var(--border)" }}>{t}</span>
        ))}
      </div>
      <input ref={inputRef} type="file" accept="image/*" multiple style={{ display: "none" }}
        onChange={(e) => { const f = Array.from(e.target.files); if (f.length) onFilesSelected(f); e.target.value = ""; }} />
    </div>
  );
}

/* ─── Ledger ─── */

function EditableItemRow({ item, idx, onUpdate, onRemove, categories }) {
  const [itemOpen, setItemOpen] = useState(false);
  const c = catMap[item.category] || catMap.other;
  return (
    <div style={{
      borderRadius: 8, marginBottom: 4, border: itemOpen ? `1px solid ${c.color}44` : "1px solid var(--border)",
      background: itemOpen ? "var(--surface-hover)" : "transparent", overflow: "hidden", transition: "all 0.15s",
    }}>
      <div onClick={() => setItemOpen(!itemOpen)}
        style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", cursor: "pointer" }}>
        <div style={{ width: 24, height: 24, borderRadius: 6, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, background: c.color + "18", flexShrink: 0 }}>{c.icon}</div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <span style={{ fontSize: 13, color: "var(--text)", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", display: "block" }}>{item.description}</span>
          <span style={{ fontSize: 10, color: c.color, fontWeight: 600 }}>{c.label}</span>
        </div>
        <div style={{ fontSize: 13, fontWeight: 700, fontFamily: "var(--font-mono)", flexShrink: 0, color: amtColor(item.amount) }}>{fmtSigned(item.amount)}</div>
        <span style={{ fontSize: 10, color: "var(--text-muted)", transform: itemOpen ? "rotate(180deg)" : "none", transition: "transform 0.2s" }}>▼</span>
      </div>
      {itemOpen && (
        <div style={{ padding: "0 10px 10px", animation: "fadeIn 0.15s ease" }}>
          <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
            <input value={item.description} onChange={(e) => onUpdate(idx, "description", e.target.value)}
              style={{ flex: 1, padding: "5px 8px", borderRadius: 8, border: "1px solid var(--border)", fontSize: 12, fontFamily: "inherit", background: "var(--bg)", color: "var(--text)" }} />
            <input type="number" value={item.amount} onChange={(e) => onUpdate(idx, "amount", e.target.value)}
              style={{ width: 90, padding: "5px 8px", borderRadius: 8, border: "1px solid var(--border)", fontSize: 12, fontFamily: "var(--font-mono)", textAlign: "right", background: "var(--bg)", color: "var(--text)" }} />
          </div>
          <div style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, color: "var(--text-muted)", marginBottom: 4 }}>Item category</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 3, marginBottom: 6 }}>
            {categories.map((cat) => (
              <Badge key={cat.id} cat={cat.id} selected={item.category === cat.id} onClick={() => onUpdate(idx, "category", cat.id)} />
            ))}
          </div>
          <button onClick={() => onRemove(idx)} style={{
            padding: "4px 10px", borderRadius: 6, border: "1px solid #FF6B6B33",
            background: "#FF6B6B12", color: "#FF6B6B", cursor: "pointer", fontSize: 10, fontFamily: "inherit", fontWeight: 600,
          }}>🗑 Remove</button>
        </div>
      )}
    </div>
  );
}

function LedgerTable({ entries, onDelete, onUpdate, filter }) {
  const [expandedId, setExpandedId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [editState, setEditState] = useState(null);
  const filtered = filter === "all" ? entries : entries.filter((e) => e.category === filter || (e.items || []).some((it) => it.category === filter));
  const sorted = [...filtered].sort((a, b) => new Date(b.date) - new Date(a.date));
  const filteredItems = filtered.flatMap((e) => {
    if (filter === "all") return e.items || [];
    return (e.items || []).filter((it) => it.category === filter);
  });
  const totalExpense = Math.abs(filteredItems.filter((i) => i.amount < 0).reduce((s, i) => s + i.amount, 0));
  const totalIncome = filteredItems.filter((i) => i.amount > 0).reduce((s, i) => s + i.amount, 0);

  const startEdit = (entry) => {
    setEditingId(entry.id);
    setEditState({
      document_title: entry.document_title,
      date: entry.date,
      category: entry.category,
      items: (entry.items || []).map((it, i) => ({ ...it, _id: i })),
    });
  };

  const cancelEdit = () => { setEditingId(null); setEditState(null); };

  const saveEdit = (entryId) => {
    if (!editState) return;
    const newTotal = editState.items.reduce((s, i) => s + i.amount, 0);
    onUpdate(entryId, {
      document_title: editState.document_title,
      date: editState.date,
      category: editState.category,
      items: editState.items.map(({ _id, ...rest }) => rest),
      total: newTotal,
    });
    setEditingId(null);
    setEditState(null);
  };

  const updateEditItem = (idx, field, val) => {
    const items = [...editState.items];
    items[idx] = { ...items[idx], [field]: field === "amount" ? parseFloat(val) || 0 : val };
    setEditState({ ...editState, items });
  };

  const removeEditItem = (idx) => {
    setEditState({ ...editState, items: editState.items.filter((_, i) => i !== idx) });
  };

  const addEditItem = () => {
    const newId = editState.items.length ? Math.max(...editState.items.map((i) => i._id)) + 1 : 0;
    setEditState({
      ...editState,
      items: [...editState.items, { _id: newId, description: "New item", amount: 0, category: editState.category || "other", confidence: "high" }],
    });
  };

  if (!sorted.length) return (
    <div style={{ textAlign: "center", padding: "48px 20px", color: "var(--text-muted)" }}>
      <div style={{ fontSize: 40, marginBottom: 10 }}>{entries.length > 0 ? "🔍" : "📒"}</div>
      <div style={{ fontSize: 14 }}>{entries.length > 0
        ? `No entries match the "${(catMap[filter] || {}).label || filter}" filter.`
        : "No entries yet. Upload a document to get started."
      }</div>
    </div>
  );

  return (
    <div>
      {filter !== "all" && (
        <div style={{
          display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10,
          padding: "8px 12px", borderRadius: 10, background: (catMap[filter]?.color || "var(--accent)") + "12",
          border: `1px solid ${(catMap[filter]?.color || "var(--accent)")}33`,
        }}>
          <span style={{ fontSize: 12, color: catMap[filter]?.color || "var(--text)", fontWeight: 600 }}>
            {catMap[filter]?.icon} Filtered: {catMap[filter]?.label} · {sorted.length} entr{sorted.length !== 1 ? "ies" : "y"}
          </span>
          <button onClick={() => {/* parent handles via filter prop */}} style={{ display: "none" }} />
        </div>
      )}
      <div style={{ display: "flex", gap: 10, marginBottom: 16, flexWrap: "wrap" }}>
        {[
          { label: "Expenses", value: "−" + fmtAbs(totalExpense), color: "#FF6B6B" },
          { label: "Income", value: "+" + fmtAbs(totalIncome), color: "#4ECDC4" },
          { label: "Net", value: fmtSigned(totalIncome - totalExpense), color: totalIncome - totalExpense >= 0 ? "#6BCB77" : "#FF6B6B" },
        ].map((s) => (
          <div key={s.label} style={{ flex: "1 1 120px", padding: "12px 14px", borderRadius: 12, background: "var(--surface)", border: "1px solid var(--border)" }}>
            <div style={{ fontSize: 10, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 1, marginBottom: 3 }}>{s.label}</div>
            <div style={{ fontSize: 18, fontWeight: 800, color: s.color, fontFamily: "var(--font-mono)" }}>{s.value}</div>
          </div>
        ))}
      </div>
      {sorted.map((entry) => {
        const isOpen = expandedId === entry.id;
        const isEditing = editingId === entry.id;
        const allEntryItems = entry.items || [];
        const cats = [...new Set(allEntryItems.map((i) => i.category))];
        const pc = catMap[entry.category] || catMap.other;
        const highCount = allEntryItems.filter((i) => i.confidence === "high").length;
        const itemTotal = allEntryItems.length || 1;
        const vScore = Math.round((highCount / itemTotal) * 100);
        const editTotal = isEditing && editState ? editState.items.reduce((s, i) => s + i.amount, 0) : entry.total;

        const isFiltered = filter !== "all";
        const matchingItems = isFiltered ? allEntryItems.filter((it) => it.category === filter) : allEntryItems;
        const hiddenItems = isFiltered ? allEntryItems.filter((it) => it.category !== filter) : [];
        const filteredSubtotal = matchingItems.reduce((s, i) => s + i.amount, 0);
        const hiddenCats = [...new Set(hiddenItems.map((i) => i.category))];
        const fc = isFiltered ? (catMap[filter] || catMap.other) : null;

        return (
          <div key={entry.id} style={{
            borderRadius: 12, marginBottom: 6, background: "var(--surface)",
            border: isEditing ? "1.5px solid #FFD93D88" : isOpen ? "1.5px solid var(--accent)" : "1px solid var(--border)",
            overflow: "hidden", transition: "border 0.2s",
          }}>
            {/* Header */}
            <div
              onClick={() => { if (!isEditing) setExpandedId(isOpen ? null : entry.id); }}
              style={{ padding: "12px 14px", cursor: isEditing ? "default" : "pointer" }}
            >
              {isEditing && editState ? (
                <div>
                  <div style={{ display: "flex", gap: 8, marginBottom: 6 }}>
                    <div style={{ width: 36, height: 36, borderRadius: 9, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 17, background: pc.color + "22", flexShrink: 0 }}>{pc.icon}</div>
                    <div style={{ flex: 1 }}>
                      <input value={editState.document_title} onChange={(e) => setEditState({ ...editState, document_title: e.target.value })}
                        style={{ width: "100%", padding: "5px 8px", borderRadius: 8, border: "1px solid var(--border)", fontSize: 13, fontWeight: 700, fontFamily: "inherit", background: "var(--bg)", color: "var(--text)" }} />
                      <input type="date" value={editState.date} onChange={(e) => setEditState({ ...editState, date: e.target.value })}
                        style={{ marginTop: 4, padding: "3px 8px", borderRadius: 8, border: "1px solid var(--border)", fontSize: 11, fontFamily: "inherit", background: "var(--bg)", color: "var(--text-muted)" }} />
                    </div>
                    <div style={{ textAlign: "right", flexShrink: 0 }}>
                      <div style={{ fontSize: 9, color: "var(--text-muted)" }}>TOTAL</div>
                      <div style={{ fontSize: 16, fontWeight: 800, fontFamily: "var(--font-mono)", color: amtColor(editTotal) }}>{fmtSigned(editTotal)}</div>
                    </div>
                  </div>
                  <div style={{ marginTop: 4, marginLeft: 44 }}>
                    <div style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, color: "var(--text-muted)", marginBottom: 4 }}>Document category</div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 3 }}>
                      {CATEGORIES.map((cat) => (
                        <Badge key={cat.id} cat={cat.id} selected={editState.category === cat.id}
                          onClick={() => setEditState({ ...editState, category: cat.id })} />
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <div style={{ width: 36, height: 36, borderRadius: 9, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 17, background: pc.color + "22", flexShrink: 0 }}>{pc.icon}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: 13, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{entry.document_title}</div>
                      <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                        {fmtDate(entry.date)} · {isFiltered
                          ? `${matchingItems.length} of ${allEntryItems.length} items match`
                          : `${allEntryItems.length} items`}
                      </div>
                    </div>
                    <div style={{ textAlign: "right", flexShrink: 0 }}>
                      <div style={{ fontSize: 15, fontWeight: 700, fontFamily: "var(--font-mono)", color: amtColor(isFiltered ? filteredSubtotal : entry.total) }}>
                        {fmtSigned(isFiltered ? filteredSubtotal : entry.total)}
                      </div>
                      {isFiltered && Math.abs(filteredSubtotal - entry.total) > 0.01 && (
                        <div style={{ fontSize: 10, color: "var(--text-muted)", fontFamily: "var(--font-mono)", marginTop: 1 }}>
                          of {fmtSigned(entry.total)}
                        </div>
                      )}
                    </div>
                    <span style={{ fontSize: 10, color: "var(--text-muted)", transform: isOpen ? "rotate(180deg)" : "none", transition: "transform 0.2s", flexShrink: 0 }}>▼</span>
                  </div>
                  {!isFiltered && cats.length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 3, marginTop: 8, marginLeft: 46 }}>
                      {cats.map((cid) => {
                        const c = catMap[cid] || catMap.other;
                        return <span key={cid} style={{ padding: "2px 8px", borderRadius: 10, fontSize: 10, background: c.color + "18", color: c.color, fontWeight: 600 }}>{c.icon} {c.label} ×{entry.items.filter((i) => i.category === cid).length}</span>;
                      })}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Expanded: View mode */}
            {isOpen && !isEditing && (
              <div style={{ animation: "fadeIn 0.25s ease" }}>
                {/* Toolbar at top */}
                <div style={{
                  padding: "7px 14px", borderTop: "1px solid var(--border)", borderBottom: "1px solid var(--border)",
                  display: "flex", justifyContent: "space-between", alignItems: "center", background: "var(--surface-alt)",
                }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    {isFiltered ? (
                      <>
                        <span style={{ fontSize: 11, color: fc.color, fontWeight: 600 }}>{fc.icon} {matchingItems.length} {fc.label.toLowerCase()} item{matchingItems.length !== 1 ? "s" : ""}</span>
                        <span style={{ fontSize: 10, color: "var(--text-muted)" }}>of {allEntryItems.length} total</span>
                      </>
                    ) : (
                      <>
                        <span style={{ fontSize: 11, color: "var(--text-muted)" }}>{allEntryItems.length} items · verified {vScore}%</span>
                        <div style={{ width: 40, height: 4, borderRadius: 2, background: "var(--border)", overflow: "hidden" }}>
                          <div style={{ height: "100%", width: `${vScore}%`, borderRadius: 2, background: vScore >= 80 ? "#6BCB77" : vScore >= 50 ? "#FFD93D" : "#FF6B6B" }} />
                        </div>
                      </>
                    )}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <button onClick={(e) => { e.stopPropagation(); startEdit(entry); }}
                      style={{ padding: "5px 12px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text-muted)", cursor: "pointer", fontSize: 11, fontFamily: "inherit", fontWeight: 600 }}>
                      ✏️ Edit
                    </button>
                    <button onClick={(e) => { e.stopPropagation(); onDelete(entry.id); }}
                      style={{ background: "none", border: "none", cursor: "pointer", fontSize: 12, color: "var(--text-muted)", padding: "4px 6px", borderRadius: 6, opacity: 0.5 }}
                      onMouseEnter={(e) => e.currentTarget.style.opacity = 1} onMouseLeave={(e) => e.currentTarget.style.opacity = 0.5}>🗑</button>
                  </div>
                </div>
                {/* Line items — filtered */}
                <div style={{ padding: "10px 14px" }}>
                  {matchingItems.map((item, idx) => {
                    const c = catMap[item.category] || catMap.other;
                    const isLow = item.confidence === "low";
                    return (
                      <div key={idx} style={{
                        display: "flex", alignItems: "center", gap: 10, padding: "8px 6px",
                        borderRadius: isLow ? 6 : 0, marginLeft: isLow ? -6 : 0, marginRight: isLow ? -6 : 0,
                        background: isLow ? "#FF6B6B08" : "transparent",
                        borderLeft: isLow ? "3px solid #FF6B6B44" : "3px solid transparent",
                        borderBottom: idx < matchingItems.length - 1 ? "1px solid var(--border)" : "none",
                      }}>
                        <div style={{ width: 24, height: 24, borderRadius: 6, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, background: c.color + "18", flexShrink: 0 }}>{c.icon}</div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                            <span style={{ fontSize: 13, color: "var(--text)", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.description}</span>
                            {item.confidence && <ConfBadge level={item.confidence} />}
                          </div>
                          <div style={{ fontSize: 10, color: c.color, fontWeight: 600, marginTop: 1 }}>{c.label}</div>
                        </div>
                        <div style={{ fontSize: 13, fontWeight: 700, fontFamily: "var(--font-mono)", flexShrink: 0, color: amtColor(item.amount) }}>{fmtSigned(item.amount)}</div>
                      </div>
                    );
                  })}
                  {/* Hidden items indicator */}
                  {isFiltered && hiddenItems.length > 0 && (
                    <div style={{
                      marginTop: 6, padding: "6px 10px", borderRadius: 8, background: "var(--surface-alt)",
                      display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap",
                    }}>
                      <span style={{ fontSize: 11, color: "var(--text-muted)" }}>+{hiddenItems.length} item{hiddenItems.length !== 1 ? "s" : ""} hidden</span>
                      {hiddenCats.map((cid) => {
                        const hc = catMap[cid] || catMap.other;
                        return <span key={cid} style={{ padding: "2px 8px", borderRadius: 10, fontSize: 10, background: hc.color + "18", color: hc.color, fontWeight: 600 }}>{hc.icon} {hc.label} ×{hiddenItems.filter((i) => i.category === cid).length}</span>;
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Expanded: Edit mode */}
            {isEditing && editState && (
              <div style={{ animation: "fadeIn 0.25s ease" }}>
                {/* Edit toolbar at top */}
                <div style={{
                  padding: "8px 14px", borderTop: "1px solid var(--border)", borderBottom: "1px solid var(--border)",
                  display: "flex", justifyContent: "space-between", alignItems: "center", background: "#FFD93D0A",
                }}>
                  <button onClick={cancelEdit} style={{
                    padding: "5px 14px", borderRadius: 8, border: "1px solid var(--border)",
                    background: "var(--surface)", color: "var(--text-muted)", cursor: "pointer", fontSize: 11, fontFamily: "inherit", fontWeight: 600,
                  }}>Cancel</button>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span style={{ fontFamily: "var(--font-mono)", fontWeight: 700, fontSize: 13, color: amtColor(editTotal) }}>{fmtSigned(editTotal)}</span>
                    <button onClick={() => saveEdit(entry.id)} style={{
                      padding: "5px 16px", borderRadius: 8, border: "none",
                      background: "var(--accent)", color: "#0F1117", cursor: "pointer", fontSize: 11, fontFamily: "inherit", fontWeight: 700,
                    }}>✓ Save</button>
                  </div>
                </div>
                {/* Editable line items */}
                <div style={{ padding: "10px 14px" }}>
                  <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.4, color: "#FFD93D", marginBottom: 8 }}>
                    ✏️ Editing line items — tap to expand
                  </div>
                  {editState.items.map((item, idx) => (
                    <EditableItemRow key={item._id} item={item} idx={idx}
                      onUpdate={updateEditItem} onRemove={removeEditItem} categories={CATEGORIES} />
                  ))}
                  <button onClick={addEditItem} style={{
                    width: "100%", padding: "8px", border: "1px dashed var(--border)", borderRadius: 8,
                    background: "none", cursor: "pointer", fontSize: 11, color: "var(--text-muted)", marginTop: 4, fontFamily: "inherit",
                  }}>+ Add item</button>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function CategoryBreakdown({ entries, filter }) {
  const filtered = filter === "all" ? entries : entries.filter((e) => e.category === filter || (e.items || []).some((it) => it.category === filter));
  const totals = {};
  filtered.forEach((e) => (e.items || []).forEach((it) => {
    if (filter !== "all" && it.category !== filter) return;
    const cat = it.category || "other";
    totals[cat] = (totals[cat] || 0) + Math.abs(it.amount);
  }));
  const grand = Object.values(totals).reduce((a, b) => a + b, 0) || 1;
  const sorted = Object.entries(totals).sort((a, b) => b[1] - a[1]);
  if (!sorted.length) return null;
  return (
    <div style={{ marginTop: 16, padding: "16px", background: "var(--surface)", borderRadius: 12, border: "1px solid var(--border)" }}>
      <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.2, color: "var(--text-muted)", marginBottom: 12 }}>Category Breakdown</div>
      {sorted.map(([catId, amount]) => {
        const c = catMap[catId] || catMap.other;
        return (
          <div key={catId} style={{ marginBottom: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4 }}>
              <span style={{ color: "var(--text)" }}>{c.icon} {c.label}</span>
              <span style={{ fontFamily: "var(--font-mono)", fontWeight: 600, color: "var(--text)" }}>{fmtAbs(amount)} <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>({((amount / grand) * 100).toFixed(0)}%)</span></span>
            </div>
            <div style={{ height: 6, borderRadius: 3, background: "var(--border)", overflow: "hidden" }}>
              <div style={{ height: "100%", width: `${(amount / grand) * 100}%`, background: c.color, borderRadius: 3, transition: "width 0.5s ease" }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ─── Analytics ─── */

const TIME_RANGES = [
  { id: "7d", label: "7 days", days: 7 },
  { id: "30d", label: "30 days", days: 30 },
  { id: "90d", label: "90 days", days: 90 },
  { id: "year", label: "This year", days: 365 },
  { id: "all", label: "All time", days: Infinity },
];

function AnalyticsTab({ entries }) {
  const [range, setRange] = useState("all");
  const rangeDays = TIME_RANGES.find((r) => r.id === range)?.days || Infinity;

  const filtered = useMemo(() => {
    if (rangeDays === Infinity) return entries;
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - rangeDays);
    return entries.filter((e) => new Date(e.date) >= cutoff);
  }, [entries, rangeDays]);

  const allItems = useMemo(() => filtered.flatMap((e) => (e.items || [])), [filtered]);
  const totalExpense = Math.abs(allItems.filter((i) => i.amount < 0).reduce((s, i) => s + i.amount, 0));
  const totalIncome = allItems.filter((i) => i.amount > 0).reduce((s, i) => s + i.amount, 0);
  const net = totalIncome - totalExpense;

  // Category breakdown for donut
  const catData = useMemo(() => {
    const totals = {};
    allItems.forEach((it) => {
      if (it.amount >= 0) return;
      const cat = it.category || "other";
      totals[cat] = (totals[cat] || 0) + Math.abs(it.amount);
    });
    return Object.entries(totals)
      .map(([id, value]) => ({ id, name: (catMap[id] || catMap.other).label, value, color: (catMap[id] || catMap.other).color }))
      .sort((a, b) => b.value - a.value);
  }, [allItems]);

  // Monthly P&L data
  const monthlyData = useMemo(() => {
    const months = {};
    filtered.forEach((e) => {
      const d = new Date(e.date);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      if (!months[key]) months[key] = { month: key, income: 0, expenses: 0 };
      (e.items || []).forEach((it) => {
        if (it.amount >= 0) months[key].income += it.amount;
        else months[key].expenses += Math.abs(it.amount);
      });
    });
    return Object.values(months).sort((a, b) => a.month.localeCompare(b.month)).map((m) => ({
      ...m,
      label: new Date(m.month + "-15").toLocaleDateString("en-PH", { month: "short", year: "2-digit" }),
      net: m.income - m.expenses,
    }));
  }, [filtered]);

  // Top expenses
  const topExpenses = useMemo(() => {
    return allItems
      .filter((i) => i.amount < 0)
      .map((i) => ({ description: i.description, amount: i.amount, category: i.category }))
      .sort((a, b) => a.amount - b.amount)
      .slice(0, 7);
  }, [allItems]);

  // Daily spending trend
  const trendData = useMemo(() => {
    const daily = {};
    filtered.forEach((e) => {
      const key = e.date;
      if (!daily[key]) daily[key] = 0;
      (e.items || []).forEach((it) => { if (it.amount < 0) daily[key] += Math.abs(it.amount); });
    });
    const sorted = Object.entries(daily).sort((a, b) => a[0].localeCompare(b[0]));
    return sorted.map(([date, spending], idx) => {
      const slice = sorted.slice(Math.max(0, idx - 6), idx + 1);
      const avg = slice.reduce((s, [, v]) => s + v, 0) / slice.length;
      return {
        date,
        label: new Date(date).toLocaleDateString("en-PH", { month: "short", day: "numeric" }),
        spending: Math.round(spending * 100) / 100,
        avg: Math.round(avg * 100) / 100,
      };
    });
  }, [filtered]);

  const tooltipStyle = { contentStyle: { background: "#1E2130", border: "1px solid #2A2D3E", borderRadius: 8, fontSize: 12 }, itemStyle: { color: "#E8E9ED" }, labelStyle: { color: "#7B7F95" } };

  if (!entries.length) return (
    <div style={{ textAlign: "center", padding: "48px 20px", color: "var(--text-muted)" }}>
      <div style={{ fontSize: 40, marginBottom: 10 }}>📊</div>
      <div style={{ fontSize: 14 }}>No data yet. Scan some documents to see analytics.</div>
    </div>
  );

  return (
    <div style={{ animation: "fadeIn 0.3s ease" }}>
      {/* Time range picker */}
      <div style={{ display: "flex", gap: 4, marginBottom: 16, overflowX: "auto", paddingBottom: 4 }}>
        {TIME_RANGES.map((r) => (
          <button key={r.id} onClick={() => setRange(r.id)} style={{
            padding: "5px 12px", borderRadius: 14, fontSize: 11, fontFamily: "inherit",
            border: range === r.id ? "1.5px solid var(--accent)" : "1px solid var(--border)",
            background: range === r.id ? "#E8A87C22" : "var(--surface)",
            color: range === r.id ? "var(--accent)" : "var(--text-muted)",
            cursor: "pointer", fontWeight: range === r.id ? 700 : 400, whiteSpace: "nowrap", flexShrink: 0,
          }}>{r.label}</button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div style={{ textAlign: "center", padding: "40px 20px", color: "var(--text-muted)" }}>
          <div style={{ fontSize: 32, marginBottom: 8 }}>🔍</div>
          <div style={{ fontSize: 13 }}>No entries in this time range.</div>
        </div>
      ) : (
        <>
          {/* Summary cards */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 20 }}>
            {[
              { label: "Total expenses", value: "−" + fmtAbs(totalExpense), color: "#FF6B6B" },
              { label: "Total income", value: "+" + fmtAbs(totalIncome), color: "#4ECDC4" },
              { label: "Net profit", value: fmtSigned(net), color: net >= 0 ? "#6BCB77" : "#FF6B6B" },
              { label: "Documents", value: filtered.length.toString(), color: "var(--text)" },
            ].map((c) => (
              <div key={c.label} style={{ padding: "12px 14px", borderRadius: 12, background: "var(--surface)", border: "1px solid var(--border)" }}>
                <div style={{ fontSize: 10, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 1, marginBottom: 2 }}>{c.label}</div>
                <div style={{ fontSize: 18, fontWeight: 800, color: c.color, fontFamily: "var(--font-mono)" }}>{c.value}</div>
              </div>
            ))}
          </div>

          {/* Income vs Expenses */}
          {monthlyData.length > 0 && (
            <div style={{ marginBottom: 24 }}>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.2, color: "var(--text-muted)", marginBottom: 10 }}>
                Income vs expenses
              </div>
              <div style={{ height: 200 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={monthlyData} barGap={2}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#2A2D3E" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 11, fill: "#7B7F95" }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 10, fill: "#7B7F95" }} axisLine={false} tickLine={false} tickFormatter={(v) => (v / 1000).toFixed(0) + "k"} />
                    <Tooltip {...tooltipStyle} formatter={(v) => fmtAbs(v)} />
                    <Bar dataKey="income" fill="#4ECDC4" radius={[3, 3, 0, 0]} maxBarSize={32} />
                    <Bar dataKey="expenses" fill="#FF6B6B" radius={[3, 3, 0, 0]} maxBarSize={32} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div style={{ display: "flex", gap: 14, marginTop: 6, fontSize: 11, color: "var(--text-muted)" }}>
                <span style={{ display: "flex", alignItems: "center", gap: 4 }}><span style={{ width: 10, height: 10, borderRadius: 2, background: "#4ECDC4" }} /> Income</span>
                <span style={{ display: "flex", alignItems: "center", gap: 4 }}><span style={{ width: 10, height: 10, borderRadius: 2, background: "#FF6B6B" }} /> Expenses</span>
              </div>
            </div>
          )}

          {/* Category donut */}
          {catData.length > 0 && (
            <div style={{ marginBottom: 24 }}>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.2, color: "var(--text-muted)", marginBottom: 10 }}>
                Spending by category
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                <div style={{ width: 140, height: 140, flexShrink: 0 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie data={catData} dataKey="value" innerRadius="55%" outerRadius="90%" paddingAngle={2} stroke="none">
                        {catData.map((d) => <Cell key={d.id} fill={d.color} />)}
                      </Pie>
                      <Tooltip {...tooltipStyle} formatter={(v) => fmtAbs(v)} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 5 }}>
                  {catData.map((d) => {
                    const pct = totalExpense > 0 ? Math.round((d.value / totalExpense) * 100) : 0;
                    return (
                      <div key={d.id} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                        <span style={{ width: 10, height: 10, borderRadius: 2, background: d.color, flexShrink: 0 }} />
                        <span style={{ flex: 1, color: "var(--text-muted)" }}>{d.name}</span>
                        <span style={{ fontFamily: "var(--font-mono)", fontWeight: 600, color: "var(--text)" }}>{pct}%</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Top expenses */}
          {topExpenses.length > 0 && (
            <div style={{ marginBottom: 24 }}>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.2, color: "var(--text-muted)", marginBottom: 10 }}>
                Top expenses
              </div>
              <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12, overflow: "hidden" }}>
                {topExpenses.map((item, idx) => {
                  const c = catMap[item.category] || catMap.other;
                  return (
                    <div key={idx} style={{
                      display: "flex", alignItems: "center", gap: 10, padding: "10px 14px",
                      borderBottom: idx < topExpenses.length - 1 ? "1px solid var(--border)" : "none",
                    }}>
                      <span style={{ fontSize: 11, color: "var(--text-muted)", width: 18, textAlign: "right", flexShrink: 0 }}>{idx + 1}</span>
                      <span style={{ width: 22, height: 22, borderRadius: 6, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, background: c.color + "18", flexShrink: 0 }}>{c.icon}</span>
                      <span style={{ flex: 1, fontSize: 12, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.description}</span>
                      <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, fontWeight: 700, color: "#FF6B6B", flexShrink: 0 }}>{fmtSigned(item.amount)}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Spending trend */}
          {trendData.length > 1 && (
            <div style={{ marginBottom: 24 }}>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.2, color: "var(--text-muted)", marginBottom: 10 }}>
                Spending trend
              </div>
              <div style={{ height: 180 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={trendData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#2A2D3E" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 9, fill: "#7B7F95" }} axisLine={false} tickLine={false} interval="preserveStartEnd" />
                    <YAxis tick={{ fontSize: 10, fill: "#7B7F95" }} axisLine={false} tickLine={false} tickFormatter={(v) => v >= 1000 ? (v / 1000).toFixed(1) + "k" : v.toString()} />
                    <Tooltip {...tooltipStyle} formatter={(v) => fmtAbs(v)} />
                    <Line dataKey="spending" stroke="#FF6B6B" strokeWidth={1.5} dot={false} />
                    <Line dataKey="avg" stroke="#E8A87C" strokeWidth={2} dot={false} strokeDasharray="4 3" />
                  </LineChart>
                </ResponsiveContainer>
              </div>
              <div style={{ display: "flex", gap: 14, marginTop: 6, fontSize: 11, color: "var(--text-muted)" }}>
                <span style={{ display: "flex", alignItems: "center", gap: 4 }}><span style={{ width: 10, height: 3, borderRadius: 1, background: "#FF6B6B" }} /> Daily spending</span>
                <span style={{ display: "flex", alignItems: "center", gap: 4 }}><span style={{ width: 10, height: 3, borderRadius: 1, background: "#E8A87C" }} /> 7-day average</span>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ─── Main ─── */

export default function LedgerApp() {
  const { entries, save, loaded } = useStorage();
  const [scanResult, setScanResult] = useState(null);
  const [thumb, setThumb] = useState(null);
  const [step, setStep] = useState(null);
  const [scanPhase, setScanPhase] = useState(null);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState("all");
  const [tab, setTab] = useState("upload");

  const prepareImage = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read the file. Please try again."));
    reader.onload = () => {
      const rawDataUrl = reader.result;
      const img = new Image();
      img.onload = () => {
        try {
          const MAX = 1568;
          let w = img.width, h = img.height;
          if (w > MAX || h > MAX) {
            const scale = MAX / Math.max(w, h);
            w = Math.round(w * scale);
            h = Math.round(h * scale);
          }
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#FFFFFF";
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          let quality = 0.85;
          let dataUrl = canvas.toDataURL("image/jpeg", quality);
          while (dataUrl.length > 5 * 1024 * 1024 && quality > 0.3) {
            quality -= 0.15;
            dataUrl = canvas.toDataURL("image/jpeg", quality);
          }
          const base64 = dataUrl.split(",")[1];
          if (!base64 || base64.length < 100) {
            reject(new Error("Image conversion failed. Please try a different image."));
            return;
          }
          resolve({ dataUrl, base64, mimeType: "image/jpeg" });
        } catch (e) {
          reject(new Error("Image processing failed: " + e.message));
        }
      };
      img.onerror = () => {
        const rawBase64 = rawDataUrl.split(",")[1];
        const rawMime = (rawDataUrl.match(/^data:([^;]+);/) || [])[1] || "image/jpeg";
        if (rawBase64 && rawBase64.length > 100 && ["image/jpeg", "image/png", "image/gif", "image/webp"].includes(rawMime)) {
          resolve({ dataUrl: rawDataUrl, base64: rawBase64, mimeType: rawMime });
        } else {
          reject(new Error("Could not process this image. Try converting it to JPG or PNG first."));
        }
      };
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
  });

  const handleFiles = async (files) => {
    setError(null); setStep("scanning"); setScanResult(null);
    try {
      const file = files[0];
      if (!file) throw new Error("No file selected.");
      if (file.size > 20 * 1024 * 1024) throw new Error("File is too large (max 20MB). Please use a smaller image.");

      const { dataUrl, base64, mimeType } = await prepareImage(file);
      setThumb(dataUrl);
      const result = await multiPassOCR(base64, mimeType, setScanPhase);
      setScanResult(result);
      setStep("preview");
      setTab("upload");
    } catch (e) { setError(e.message || "Failed to process image."); setStep(null); setScanPhase(null); }
  };

  const handleConfirm = (data) => {
    save([...entries, { ...data, id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6) }]);
    setScanResult(null); setThumb(null); setStep(null); setTab("ledger");
  };
  const discard = () => { setScanResult(null); setThumb(null); setStep(null); setScanPhase(null); };

  if (!loaded) return null;

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", color: "var(--text)", fontFamily: "var(--font)", maxWidth: 520, margin: "0 auto", padding: "0 16px 80px" }}>

      <div style={{ padding: "28px 0 20px", animation: "fadeIn 0.5s ease" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ width: 36, height: 36, borderRadius: 10, background: "linear-gradient(135deg, #E8A87C, #D4A5A5)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18 }}>📒</div>
          <div>
            <div style={{ fontSize: 20, fontWeight: 800, letterSpacing: -0.5 }}>FinTrack</div>
            <div style={{ fontSize: 11, color: "var(--text-muted)", letterSpacing: 0.5 }}>Smart Ledger · Adaptive OCR</div>
          </div>
        </div>
      </div>

      <div style={{ display: "flex", gap: 4, marginBottom: 20, background: "var(--surface)", padding: 4, borderRadius: 12, border: "1px solid var(--border)" }}>
        {[{ id: "upload", label: "📸 Scan" }, { id: "ledger", label: "📒 Ledger", count: entries.length || null }, { id: "analytics", label: "📊 Analytics" }].map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} style={{
            flex: 1, padding: "10px 8px", borderRadius: 9, border: "none",
            background: tab === t.id ? "var(--accent)" : "transparent", color: tab === t.id ? "#0F1117" : "var(--text-muted)",
            fontWeight: tab === t.id ? 700 : 500, fontSize: 12, cursor: "pointer", fontFamily: "inherit",
          }}>{t.label}{t.count ? ` (${t.count})` : ""}</button>
        ))}
      </div>

      {tab === "upload" && (
        <div style={{ animation: "fadeIn 0.3s ease" }}>
          {!step && (
            <>
              <UploadZone onFilesSelected={handleFiles} />
              <div style={{
                display: "flex", alignItems: "center", gap: 12, margin: "14px 0",
              }}>
                <div style={{ flex: 1, height: 1, background: "var(--border)" }} />
                <span style={{ fontSize: 11, color: "var(--text-muted)", flexShrink: 0 }}>or</span>
                <div style={{ flex: 1, height: 1, background: "var(--border)" }} />
              </div>
              <button onClick={() => setStep("manual")} style={{
                width: "100%", padding: "14px", borderRadius: 12, border: "1px solid var(--border)",
                background: "var(--surface)", cursor: "pointer", display: "flex", alignItems: "center",
                justifyContent: "center", gap: 8, transition: "all 0.2s",
              }}
                onMouseEnter={(e) => e.currentTarget.style.borderColor = "var(--accent)"}
                onMouseLeave={(e) => e.currentTarget.style.borderColor = "var(--border)"}
              >
                <span style={{ fontSize: 20 }}>✍️</span>
                <div style={{ textAlign: "left" }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>Add Manually</div>
                  <div style={{ fontSize: 11, color: "var(--text-muted)" }}>Type in ledger entries by hand</div>
                </div>
              </button>
            </>
          )}
          {step === "scanning" && <ScanProgress phase={scanPhase} />}
          {step === "manual" && (
            <ManualEntryForm
              onConfirm={handleConfirm}
              onCancel={() => setStep(null)}
            />
          )}
          {error && (
            <div style={{ marginTop: 14, padding: "14px 16px", borderRadius: 12, background: "#FF6B6B12", border: "1px solid #FF6B6B33" }}>
              <div style={{ color: "#FF6B6B", fontSize: 13, marginBottom: 10 }}>⚠️ {error}</div>
              <button onClick={() => { setError(null); }}
                style={{
                  padding: "8px 18px", borderRadius: 8, border: "1px solid var(--border)",
                  background: "var(--surface)", color: "var(--text)", cursor: "pointer",
                  fontSize: 12, fontFamily: "inherit", fontWeight: 600,
                }}>📸 Try Another Image</button>
            </div>
          )}
          {step === "preview" && scanResult && <ScanPreview result={scanResult} thumb={thumb} onEdit={() => setStep("edit")} onDiscard={discard} />}
          {step === "edit" && scanResult && <ScanEditor result={scanResult} thumb={thumb} onConfirm={handleConfirm} onBack={() => setStep("preview")} />}
          {!step && entries.length > 0 && (
            <div style={{ marginTop: 20, textAlign: "center" }}>
              <button onClick={() => setTab("ledger")} style={{ padding: "10px 20px", borderRadius: 10, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text-muted)", cursor: "pointer", fontSize: 12, fontFamily: "inherit" }}>
                View Ledger → {entries.length} entr{entries.length !== 1 ? "ies" : "y"}
              </button>
            </div>
          )}
        </div>
      )}

      {tab === "ledger" && (
        <div style={{ animation: "fadeIn 0.3s ease" }}>
          {entries.length > 0 && (
            <div style={{ display: "flex", gap: 4, marginBottom: 14, overflowX: "auto", paddingBottom: 4 }}>
              <button onClick={() => setFilter("all")} style={{
                padding: "5px 12px", borderRadius: 16, fontSize: 11, fontFamily: "inherit",
                border: filter === "all" ? "1.5px solid var(--accent)" : "1px solid var(--border)",
                background: filter === "all" ? "#E8A87C18" : "var(--surface)",
                color: filter === "all" ? "var(--accent)" : "var(--text-muted)", cursor: "pointer", fontWeight: filter === "all" ? 700 : 400, flexShrink: 0,
              }}>All</button>
              {CATEGORIES.filter((c) => entries.some((e) => (e.items || []).some((it) => it.category === c.id))).map((cat) => (
                <button key={cat.id} onClick={() => setFilter(cat.id)} style={{
                  padding: "5px 12px", borderRadius: 16, fontSize: 11, fontFamily: "inherit",
                  border: filter === cat.id ? `1.5px solid ${cat.color}` : "1px solid var(--border)",
                  background: filter === cat.id ? cat.color + "22" : "var(--surface)",
                  color: filter === cat.id ? cat.color : "var(--text-muted)", cursor: "pointer", fontWeight: filter === cat.id ? 700 : 400, flexShrink: 0,
                }}>{cat.icon} {cat.label}</button>
              ))}
            </div>
          )}
          <LedgerTable entries={entries} onDelete={(id) => save(entries.filter((e) => e.id !== id))}
            onUpdate={(id, updates) => save(entries.map((e) => e.id === id ? { ...e, ...updates } : e))}
            filter={filter} />
          <CategoryBreakdown entries={entries} filter={filter} />
          {entries.length > 0 && (
            <div style={{ marginTop: 20, textAlign: "center" }}>
              <button onClick={() => {
                const rows = ["Date,Title,Item,Category,Amount,Confidence"];
                entries.forEach((e) => (e.items || []).forEach((it) => {
                  const c = catMap[it.category] || catMap.other;
                  rows.push(`${e.date},"${e.document_title}","${it.description}",${c.label},${it.amount},${it.confidence || "n/a"}`);
                }));
                const blob = new Blob([rows.join("\n")], { type: "text/csv" });
                const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "fintrack-ledger.csv"; a.click();
              }} style={{ padding: "10px 24px", borderRadius: 10, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", cursor: "pointer", fontSize: 12, fontFamily: "inherit", fontWeight: 600 }}>
                ⬇ Export CSV
              </button>
            </div>
          )}
        </div>
      )}

      {tab === "analytics" && <AnalyticsTab entries={entries} />}
    </div>
  );
}
