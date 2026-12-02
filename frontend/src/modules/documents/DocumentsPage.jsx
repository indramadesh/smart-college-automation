// Documents & certificates hub: requests, review queue, issued certificates, uploaded documents, templates.
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { PageHeader, Tabs } from "../../components/ui";
import RequestsTab from "./RequestsTab";
import CertificatesTab from "./CertificatesTab";
import StudentDocsTab from "./StudentDocsTab";
import TypesTab from "./TypesTab";

export default function DocumentsPage() {
    const { can, user } = useAuth();
    const [params, setParams] = useSearchParams();
    const isRequester = can("documents.request");
    const isReviewer = can("documents.approve", "documents.process", "documents.manage");
    const tabs = [
        isRequester && { value: "requests", label: "My requests" },
        isReviewer && { value: "queue", label: "Review queue" },
        isReviewer && { value: "all", label: "All requests" },
        { value: "certificates", label: isReviewer ? "Issued certificates" : "My certificates" },
        (user.student || can("documents.process", "documents.manage", "documents.approve")) && { value: "uploads", label: user.student ? "My documents" : "Student documents" },
        can("documents.manage") && { value: "types", label: "Certificate templates" },
    ].filter(Boolean);
    const tab = tabs.some((t) => t.value === params.get("tab")) ? params.get("tab") : tabs[0].value;
    return (
        <>
            <PageHeader
                title="Documents & Certificates"
                subtitle={isReviewer ? "Review certificate requests, issue and verify certificates, and check uploaded documents" : "Request certificates, track their status and keep your documents in one place"}
            />
            <Tabs tabs={tabs} value={tab} onChange={(v) => setParams({ tab: v }, { replace: true })} />
            <div className="mt-1">
                {tab === "requests" && <RequestsTab mode="mine" />}
                {tab === "queue" && <RequestsTab mode="queue" />}
                {tab === "all" && <RequestsTab mode="all" />}
                {tab === "certificates" && <CertificatesTab />}
                {tab === "uploads" && <StudentDocsTab />}
                {tab === "types" && <TypesTab />}
            </div>
        </>
    );
}
