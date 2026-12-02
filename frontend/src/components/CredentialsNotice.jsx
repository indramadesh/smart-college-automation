import { Modal, Button } from "./ui";

/** Shows a one-time temporary password after creating an account. */
export default function CredentialsNotice({ creds, onClose }) {
    if (!creds) return null;
    return (
        <Modal open title="Account created" onClose={onClose} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
            <div className="stack">
                <p>Share these sign-in details with the user securely. The temporary password is shown only once and must be changed at first login.</p>
                <dl className="kv">
                    <dt>Email</dt>
                    <dd>{creds.email}</dd>
                    {creds.code && (
                        <>
                            <dt>ID</dt>
                            <dd className="mono">{creds.code}</dd>
                        </>
                    )}
                    <dt>Temporary password</dt>
                    <dd>
                        <code style={{ fontSize: 15 }}>{creds.temporaryPassword || "(password was set manually)"}</code>
                    </dd>
                </dl>
            </div>
        </Modal>
    );
}
