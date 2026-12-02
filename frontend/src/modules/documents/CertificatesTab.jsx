import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useApi } from "../../hooks/useApi";
import { qs } from "../../services/api";
import { Async, Card, DataTable, EmptyState, Input, Pagination, Select } from "../../components/ui";
import { fmtDate } from "../../utils/format";
import { CertStatus } from "./DocBadges";

export default function CertificatesTab() {
    const navigate = useNavigate();
    const [page, setPage] = useState(1);
    const [search, setSearch] = useState("");
    const [status, setStatus] = useState("");
    const list = useApi(`/documents/certificates${qs({ search, status, page })}`, { paged: true });
    return (
        <Card
            title="Certificates"
            flush
            actions={
                <>
                    <Input placeholder="Name, ID or serial…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} style={{ width: 220 }} />
                    <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} placeholder="Any status" options={[{ value: "valid", label: "Valid" }, { value: "revoked", label: "Revoked" }]} />
                </>
            }
        >
            <Async state={list}>
                {(rows) => (
                    <>
                        <DataTable
                            rows={rows}
                            onRowClick={(c) => navigate(`/documents/certificates/${c.id}`)}
                            columns={[
                                { key: "serial_no", label: "Serial", render: (c) => <span className="mono">{c.serial_no}</span> },
                                { key: "type_name", label: "Certificate" },
                                { key: "student_name", label: "Student", render: (c) => <>{c.student_name} <span className="subtle">{c.student_code}</span></> },
                                { key: "issued_at", label: "Issued", render: (c) => fmtDate(c.issued_at) },
                                { key: "status", label: "Status", render: (c) => <CertStatus status={c.status} /> },
                            ]}
                            empty={<EmptyState icon="certificate" title="No certificates yet">Issued certificates appear here and can be printed any time.</EmptyState>}
                        />
                        <Pagination meta={list.meta} onPage={setPage} />
                    </>
                )}
            </Async>
        </Card>
    );
}
