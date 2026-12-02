// Certificate types and templates (admin).
import { useState } from "react";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { Async, Badge, Button, Card, DataTable, Field, Input, Modal, Textarea } from "../../components/ui";
import { PLACEHOLDERS, rupees } from "./docsConstants";

const blank = { key: "", code: "", name: "", title: "", bodyTemplate: "", requiresHod: false, feeRupees: "0", isRequestable: true, isActive: true };

function TypeModal({ type, onClose, onDone }) {
    const toast = useToast();
    const isNew = !type.id;
    const [f, setF] = useState(
        isNew
            ? blank
            : {
                  key: type.key, code: type.code, name: type.name, title: type.title, bodyTemplate: type.body_template, requiresHod: type.requires_hod,
                  feeRupees: String(type.fee_paise / 100), isRequestable: type.is_requestable, isActive: type.is_active,
              }
    );
    const [busy, setBusy] = useState(false);
    const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
    const save = async () => {
        setBusy(true);
        try {
            const body = {
                name: f.name, title: f.title, bodyTemplate: f.bodyTemplate, requiresHod: f.requiresHod,
                feePaise: Math.round(Number(f.feeRupees || 0) * 100), isRequestable: f.isRequestable, isActive: f.isActive,
            };
            if (isNew) await api.post("/documents/types", { ...body, key: f.key, code: f.code });
            else await api.put(`/documents/types/${type.id}`, body);
            toast.success("Template saved");
            onDone();
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            wide
            title={isNew ? "New certificate type" : `Edit: ${type.name}`}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" loading={busy} onClick={save}>
                        Save
                    </Button>
                </>
            }
        >
            <div className="form-grid">
                {isNew && (
                    <>
                        <Field label="Key" hint="lowercase, e.g. migration">
                            <Input value={f.key} onChange={set("key")} />
                        </Field>
                        <Field label="Serial code" hint="2–6 capitals, e.g. MIG">
                            <Input value={f.code} onChange={set("code")} />
                        </Field>
                    </>
                )}
                <Field label="Name">
                    <Input value={f.name} onChange={set("name")} />
                </Field>
                <Field label="Printed title">
                    <Input value={f.title} onChange={set("title")} />
                </Field>
                <Field label="Fee (₹, informational)">
                    <Input type="number" min="0" step="0.01" value={f.feeRupees} onChange={set("feeRupees")} />
                </Field>
                <Field label="Options">
                    <label className="checkbox">
                        <input type="checkbox" checked={f.requiresHod} onChange={set("requiresHod")} /> HOD approval before office
                    </label>
                    <label className="checkbox">
                        <input type="checkbox" checked={f.isRequestable} onChange={set("isRequestable")} /> Students can request it
                    </label>
                    <label className="checkbox">
                        <input type="checkbox" checked={f.isActive} onChange={set("isActive")} /> Active
                    </label>
                </Field>
                <Field label="Body template" full hint={`Placeholders: ${PLACEHOLDERS.map((p) => `{{${p}}}`).join(" ")}`}>
                    <Textarea rows={8} value={f.bodyTemplate} onChange={set("bodyTemplate")} />
                </Field>
            </div>
        </Modal>
    );
}

export default function TypesTab() {
    const types = useApi("/documents/types");
    const [editing, setEditing] = useState(null);
    return (
        <Card
            title="Certificate types & templates"
            flush
            actions={
                <Button variant="primary" icon="plus" onClick={() => setEditing({})}>
                    New type
                </Button>
            }
        >
            <Async state={types}>
                {(rows) => (
                    <DataTable
                        rows={rows}
                        onRowClick={setEditing}
                        columns={[
                            { key: "name", label: "Name", render: (t) => <><strong>{t.name}</strong><div className="subtle">{t.title}</div></> },
                            { key: "code", label: "Serial code", render: (t) => <span className="mono">{t.code}</span> },
                            { key: "requires_hod", label: "Route", render: (t) => (t.requires_hod ? "HOD → Office" : "Office") },
                            { key: "fee_paise", label: "Fee", render: (t) => rupees(t.fee_paise) },
                            { key: "is_active", label: "", render: (t) => <>{!t.is_active && <Badge>Inactive</Badge>} {!t.is_requestable && <Badge tone="info">System</Badge>}</> },
                        ]}
                    />
                )}
            </Async>
            {editing && (
                <TypeModal
                    type={editing}
                    onClose={() => setEditing(null)}
                    onDone={() => {
                        setEditing(null);
                        types.reload();
                    }}
                />
            )}
        </Card>
    );
}
