import { Badge } from "../../components/ui";
import { DOC_STATUS, REQUEST_STATUS } from "./docsConstants";

export function RequestStatus({ status }) {
    const s = REQUEST_STATUS[status] || { label: status, tone: "" };
    return <Badge tone={s.tone}>{s.label}</Badge>;
}

export function DocStatus({ status }) {
    const s = DOC_STATUS[status] || { label: status, tone: "" };
    return <Badge tone={s.tone}>{s.label}</Badge>;
}

export function CertStatus({ status }) {
    return <Badge tone={status === "valid" ? "success" : "danger"}>{status === "valid" ? "Valid" : "Revoked"}</Badge>;
}
