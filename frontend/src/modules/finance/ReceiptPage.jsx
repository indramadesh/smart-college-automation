// Printable fee receipt (window.print(); the integrator's print CSS shows only .printable).
import { Link, useParams } from "react-router-dom";
import { useApi } from "../../hooks/useApi";
import { Async, Button, Card, PageHeader } from "../../components/ui";
import { fmtDate, fmtDateTime } from "../../utils/format";
import { amountInWords, fmtMoney } from "./money";

export default function ReceiptPage() {
    const { id } = useParams();
    const r = useApi(`/finance/receipts/${id}`);
    return (
        <>
            <PageHeader title="Fee receipt" back={<Link to="/fees" className="subtle">← Fees</Link>} actions={<Button variant="primary" icon="printer" onClick={() => window.print()}>Print</Button>} />
            <Async state={r}>
                {(x) => (
                    <Card>
                        <div className="printable" style={{ maxWidth: 720, margin: "0 auto", padding: 24 }}>
                            <div className="center" style={{ borderBottom: "2px solid #111", paddingBottom: 12, marginBottom: 16 }}>
                                <h2 style={{ margin: 0 }}>{x.institutionName}</h2>
                                <div>FEE RECEIPT</div>
                            </div>
                            <div className="row between mb-2">
                                <div>
                                    Receipt No: <strong className="mono">{x.receipt_no}</strong>
                                </div>
                                <div>Date: {fmtDateTime(x.issued_at)}</div>
                            </div>
                            <dl className="kv mb-2">
                                <dt>Student</dt><dd>{x.student_name}</dd>
                                <dt>Student ID / Adm. No</dt><dd className="mono">{x.student_code} / {x.admission_no}</dd>
                                <dt>Course / Class</dt><dd>{x.course_name}{x.section_label ? ` · ${x.section_label}` : ""}{x.academic_year_name ? ` · ${x.academic_year_name}` : ""}</dd>
                                <dt>Invoice</dt><dd><span className="mono">{x.invoice_no}</span> — {x.invoice_title}</dd>
                                <dt>Payment mode</dt><dd>{x.mode.replace("_", " ").toUpperCase()}{x.reference ? ` · Ref ${x.reference}` : ""}</dd>
                                <dt>Paid on</dt><dd>{fmtDate(x.paid_on)}</dd>
                            </dl>
                            <table className="table" style={{ marginBottom: 12 }}>
                                <tbody>
                                    <tr><td>Amount received</td><td className="right"><strong style={{ fontSize: 18 }}>{fmtMoney(x.amount_paise)}</strong></td></tr>
                                    <tr><td colSpan={2}><em>{amountInWords(x.amount_paise)}</em></td></tr>
                                    <tr><td>Invoice total (incl. late fee, after concessions)</td><td className="right">{fmtMoney(Number(x.gross_paise) - Number(x.concession_paise) + Number(x.late_fee_paise))}</td></tr>
                                    <tr><td>Invoice balance (as of now)</td><td className="right">{fmtMoney(x.balance_after_paise)}</td></tr>
                                </tbody>
                            </table>
                            <div className="row between" style={{ marginTop: 40 }}>
                                <div className="subtle">Received by: {x.issued_by_name || "—"}</div>
                                <div style={{ borderTop: "1px solid #111", paddingTop: 4, minWidth: 180, textAlign: "center" }}>Authorised signatory</div>
                            </div>
                            <p className="subtle" style={{ marginTop: 16, fontSize: 12 }}>This is a computer-generated receipt. Verify at the accounts office using the receipt number.</p>
                        </div>
                    </Card>
                )}
            </Async>
        </>
    );
}
