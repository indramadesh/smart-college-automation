import { Badge } from "../../components/ui";

const TONES = { paid: "success", partial: "warning", unpaid: "", overdue: "danger", cancelled: "", pending: "info", verified: "success", rejected: "danger" };

export default function FeeStatus({ status }) {
    return <Badge tone={TONES[status] ?? ""}>{String(status || "—").replace(/_/g, " ")}</Badge>;
}
