# Running a College Fully Online: Automation Research and Gap Analysis

*Prepared 2 December 2026. Scope: an Indian engineering/arts college that may grow into a university, run with the goal "anything that can be done online must be done online, no manual work".*

**How to read this document**

- **Status** compares each feature with the project as described in `README.md`, checked against the code layout (`backend/src/modules`, `database/migrations`). **Have** means built. **Partial** means some of it is built, or it exists with a manual step. **Missing** means nothing is built yet.
- **Priority:** **P0** is needed for a real pilot with one batch of real students and money. **P1** is needed in the first full academic year. **P2** adds scale, polish or advantage.
- **Accuracy notes.** Regulatory details change often. Each place I could not confirm a detail against a primary (government) text is marked **[verify]**. The sources in §6 are split into pages I fetched and read, and pages I saw only as search-result extracts.

---

## 1. Executive summary

### What "fully online and automated" actually requires

Commercial and government higher-education platforms have converged on the same shape, whether Indian (Samarth eGov, MasterSoft, Camu, Fedena) or global (Workday Student, Ellucian, PeopleSoft Campus Solutions, Anthology). Samarth, the Ministry of Education's ERP for HEIs, is the clearest benchmark. It has **41 modules in five domains**:

1. Academics and student lifecycle
2. HR and employee lifecycle
3. Finance, accounts and supply chain
4. Governance and decision support
5. Facilities and services

"Fully automated" depends on four things more than on any single module:

1. **Every money flow is online and reconciles itself.** This needs a payment gateway with signed webhooks, UPI, e-mandates, automatic receipts and automatic posting to the ledger or Tally. Today the project explicitly returns `501 GATEWAY_NOT_CONFIGURED`, so every rupee still passes through an accountant.
2. **Every message reaches people outside the app.** That means email, SMS (TRAI DLT-registered templates), WhatsApp (approved templates) and push. Right now notifications are in-app only. Password resets are printed to the server log, and applicants get no email. Without these channels, every reminder, due notice, OTP and admission update becomes someone's manual phone call.
3. **Every approval is a configurable workflow with deadlines and escalation.** The project has hard-coded approval chains for leave and certificates. It has no general workflow engine with SLAs, auto-escalation, delegation or e-signature. Once workflows exist, the same engine covers grievances, purchases, file movement and committee decisions.
4. **Every regulator gets its data from the system, not from people with spreadsheets.** India requires periodic, structured data from every HEI:
   - AISHE (every year)
   - NAAC AQAR (every year, online only)
   - NIRF data capture
   - ABC/APAAR credit uploads (UGC deadline: credits for 2025 exams by 30 June 2026)
   - NAD/DigiLocker awards as machine-readable CSV
   - NSP scholarship verification
   - Anti-ragging undertaking reference numbers
   - UGC public self-disclosure on the website
   - AICTE mandatory disclosure

   The "One Nation One Data" direction for NAAC, NIRF and AISHE makes consistent, auditable source data even more important. Today none of these exports exist.

### The project today

The project already has an unusually strong base for a pilot:

- QR and face attendance with anti-fraud design
- Auto-generated timetables
- An LMS
- An exam cycle that runs from schedule to hall ticket (with eligibility checks) to marks, SGPA and results
- A fee engine with gap-free receipts and a campus wallet built on a ledger
- Admissions from public application to one-click enrolment
- Certificates with public QR verification
- Leave with substitutes
- Digital ID cards
- Fine-grained RBAC and audit logs

Roughly **35–40% of a full college ERP** is built, and the core academic loop is in better shape than many mid-market Indian products. (This is my estimate, counting the catalogue in §2.)

### The biggest gaps, in order of impact

| # | Gap | Why it matters |
|---|---|---|
| 1 | **Payment gateway + UPI + auto-reconciliation** | No money can move without a human; blocks "online fees", wallet top-up and admission fees |
| 2 | **Outbound email/SMS/WhatsApp/push with templates** | Without them, no automated reminder reaches anyone who isn't logged in; also blocks OTP, password reset and applicant updates |
| 3 | **Scheduled-job/rules engine + generic approval workflow with SLA escalation** | This is the "automation backbone"; today automation is hand-coded per module |
| 4 | **Statutory data layer: APAAR/ABC ID, NAD CSV export, AISHE/NAAC/NIRF reports** | Mandatory for any UGC/AICTE institution; currently zero coverage |
| 5 | **OBE: CO/PO mapping and attainment** | Required for NBA, and central to NAAC Criterion 2; engineering colleges can't get accredited without it |
| 6 | **HR & payroll (EPF/ESI/PT/TDS), staff recruitment, appraisal** | Staff exist only as a directory; salaries are the institution's largest cost |
| 7 | **Accounting ledger / Tally export, budget, purchase & inventory** | Fee collection exists, but there's no general ledger, so accounts are still re-keyed |
| 8 | **Online assessment: question bank, proctored quizzes, on-screen evaluation, revaluation** | Needed for "exams online"; marks are typed in today |
| 9 | **Student services: grievance (UGC 2023 regulations), anti-ragging, feedback surveys, mentoring, placements, alumni** | Several are regulatory obligations, not optional extras |
| 10 | **DPDP Act compliance tooling, MFA, backups/DR, CERT-In logging** | The project handles biometrics and children's data; DPDP Rules were notified in November 2025 with phased obligations |

---

## 2. Master feature catalogue

Each table row gives: what the feature is, what manual work it removes, its status in this project, its priority, and its Indian regulatory relevance.

### 2.1 Admissions and enrolment (enquiry → admission → enrolment)

| Feature | Description | Automation (manual work removed) | Status | Pri | India compliance |
|---|---|---|---|---|---|
| Enquiry / lead CRM | Capture enquiries from website, ads, walk-ins, chat; lead stages, counsellor assignment, follow-up tasks | Auto-assign leads, auto follow-up messages, no call registers | Missing | P1 | – |
| Public online application | Multi-step form, document upload, status tracking | Replaces paper forms | **Have** | – | – |
| Application fee online | Pay at submission via UPI/card | No DD/cash counter | Missing (no gateway) | P0 | – |
| Document verification (DigiLocker pull) | Fetch Class 10/12 marksheets, caste/income certificates from DigiLocker with consent (Requester API) | Eliminates manual checking of photocopies | Partial (upload + manual verify) | P1 | DigiLocker Requester API via API Setu |
| Merit list / seat matrix / reservation | Auto-rank by configurable formula; category and quota seat matrix; rounds | No manual merit sheets | Partial (merit list exists; no reservation matrix or rounds) | P1 | State/central reservation rules |
| Counselling-round integration | Import allotments from state CET counselling (e.g. KCET, TNEA, JoSAA) | No re-typing of allotted candidates | Missing | P2 | State counselling bodies (formats vary) [verify] |
| Offer letter with e-sign + auto-expiry | Generate and send offer; auto-lapse seat if fee not paid by deadline | No chasing candidates | Missing | P1 | Aadhaar eSign (CCA) optional |
| One-click enrolment | Create student and parent accounts, roll number, section | No double entry | **Have** | – | – |
| APAAR/ABC ID capture and validation | Mandatory field at enrolment; validate format; bulk import from ABC portal | Avoids manual collection drives | Missing | **P0** | UGC/MoE: APAAR ID required for credit upload |
| Anti-ragging undertaking reference | Mandatory field for student and parent undertaking reference numbers (antiragging.in / amanmovement.org), every academic year | Replaces paper affidavits; auto-reminds non-filers | Missing | **P0** | UGC anti-ragging regulations; revised online procedure |
| Admission fee + first-installment auto-invoice | On enrolment, generate fee invoice from structure | No manual invoicing | Partial (invoice per section exists; not auto on enrolment) [verify in code] | P0 | – |
| Lateral entry / transfer / credit transfer | Admit with prior credits from ABC | – | Missing | P2 | NEP multiple entry-exit; ABC |

### 2.2 Student information and lifecycle

| Feature | Description | Automation | Status | Pri | Compliance |
|---|---|---|---|---|---|
| Student master record | Profile, guardians, IDs, category, documents | – | **Have** | – | AISHE needs category, gender, PwD, minority, domicile fields [verify field list] |
| Parent linking + parent portal | Parents see attendance, fees, results | – | **Have** (web; no native app) | – | – |
| Promotion / semester rollover | Auto-promote eligible students, carry backlogs, detain on rules | Removes year-end manual promotion | Missing | **P0** | University ordinance rules |
| Student status changes | Dropout, break-of-study, readmission, transfer, exit with certificate or diploma | Workflow plus auto certificate | Partial (TC certificate exists) | P1 | NEP multiple entry-exit; UGC 2021 guidelines |
| Discipline / conduct records | Incidents, hearings, penalties | – | Missing | P2 | Anti-ragging committee records |
| Bulk CSV import/export | – | – | **Have** | – | – |
| Student self-service profile update with approval | Student edits; office approves changes to critical fields | No forms to office | Missing | P1 | DPDP: right to correction |

### 2.3 Academics: curriculum, OBE, planning, teaching

| Feature | Description | Automation | Status | Pri | Compliance |
|---|---|---|---|---|---|
| Programmes / courses / sections / subjects | Academic structure | – | **Have** | – | – |
| Curriculum and regulation versions | Scheme of study per batch (regulation year), credits, L-T-P, electives, CBCS baskets | Correct rules applied automatically per batch | Missing (subjects exist, no regulation versioning) | **P0** | CBCS (NAAC metric); NEP credit framework |
| Elective / open-elective registration | Students choose electives online within capacity; auto-allocate by preference or CGPA | Removes paper option forms | Missing | P1 | CBCS |
| **OBE: CO/PO/PSO definition and mapping** | Course outcomes per subject; CO–PO articulation matrix (1–3) | Removes Excel mapping files | Missing | **P0 (engineering)** | NBA SAR; NAAC Criterion 2 (learning outcomes) |
| **CO attainment (direct + indirect)** | Tag each question/assignment to COs; compute attainment from marks; indirect attainment from course-exit surveys; common weighting 70/30 or 80/20 (institution-defined) | Removes weeks of spreadsheet work per semester | Missing | **P0 (engineering)** | NBA; NAAC |
| PO attainment and gap actions | Roll up CO→PO; set targets; record corrective actions | Auto reports for SAR | Missing | P1 | NBA |
| Lesson plan / course file | Topic-wise plan vs. delivered; auto-filled from attendance session topics | Course file generated, not compiled by hand | Missing | P1 | NAAC/NBA course-file evidence |
| Academic calendar | Institution and department calendar, holidays, exam windows; drives timetable and attendance | Auto-blocks holidays, auto-schedules reminders | Missing (leave calendar only) | **P0** | – |
| Timetable auto-generation | – | – | **Have** | – | – |
| Substitution / adjustments | Auto-suggest substitute when faculty on leave | – | **Have** (leave substitutes) | – | – |
| Faculty workload | – | – | **Have** | – | AICTE faculty norms |
| Online classes | Integration with Google Meet / MS Teams / Zoom / BigBlueButton; auto-create links from timetable; attendance from meeting logs | No manual link sharing | Missing | P1 | UGC online/ODL rules if credit-bearing |
| LMS: materials, assignments, grading | – | – | **Have** | – | – |
| LMS: quizzes, rubrics, plagiarism check, discussion | Auto-graded quizzes, rubric grading, similarity check | Removes manual quiz grading | Missing | P1 | – |
| MOOC / SWAYAM credit mapping | Record SWAYAM/NPTEL credits and transfer them into the transcript | No manual credit transfer | Missing | P2 | UGC SWAYAM credit regulations |
| LTI 1.3 / standards | Plug in external tools (Moodle, Gradescope, publisher content) | – | Missing | P2 | 1EdTech LTI, OneRoster |
| Mentoring / counselling | Mentor–mentee allocation, meeting logs, risk flags | Auto-allocate; auto-alert mentor on risk | Missing | P1 | NAAC (student mentoring ratio metric) [verify] |

### 2.4 Attendance

| Feature | Description | Automation | Status | Pri | Compliance |
|---|---|---|---|---|---|
| Rotating QR + face verification | – | – | **Have** | – | DPDP: biometric data, consent |
| Liveness detection | Prevent photo/video spoofing | – | Missing (on roadmap) | P1 | – |
| Shortage alerts + auto-detention list | – | Partial: alerts exist; detention list → hall-ticket block exists | **Have/Partial** | – | University 75% rule (typical) |
| Biometric / RFID device integration | Staff attendance from devices; gate RFID | No manual muster | Missing | P1 | – |
| Staff attendance | Daily staff attendance feeding payroll (LOP) | Removes muster roll | Missing | **P0** (with payroll) | – |
| Online-class attendance import | From Meet/Teams logs | – | Missing | P2 | – |

### 2.5 Examinations, evaluation, results, credentials

| Feature | Description | Automation | Status | Pri | Compliance |
|---|---|---|---|---|---|
| Exam schedule with clash checks; hall tickets with eligibility | – | – | **Have** | – | – |
| Exam registration + exam fee online | Students register for regular, arrear and supplementary papers; auto fee | No exam forms | Partial (supplementary type exists; no registration/fee flow) | **P0** | – |
| Seating plan / room allocation | Auto seating by register number, mixing branches | Removes manual seating charts | Partial (room + invigilator clash checks; no seat plan) [verify] | P1 | – |
| Question bank + paper generation | Tagged by CO, Bloom level, difficulty; auto-generate blueprint-balanced papers; paper-setter portal | Removes manual paper setting | Missing | P1 | OBE/NBA (Bloom mapping) |
| Online / proctored exams | Timed quizzes, randomisation, lockdown browser (Safe Exam Browser), webcam proctoring, ID check | Exams with no hall | Missing | P1 | UGC ODL & Online Programmes Regulations 2020: learner authentication; proctored end-term exams [verify current text] |
| OMR scanning integration | Import OMR results for objective tests | Removes manual checking | Missing | P2 | – |
| On-screen evaluation (OSM) | Scan answer scripts; evaluators mark question-wise on screen; auto-totalling; double valuation with third valuation on discrepancy; masked identity | Removes physical script movement, totalling errors | Missing | P1 (P0 for an autonomous college) | Used by AKTU, Kuvempu, OU, JNTU-H; CBSE 2026 |
| Internal assessment computation | Configurable formula (best of 2 internals + assignments + attendance marks) | Auto internals | Partial (component marks exist; configurable formula?) [verify] | P0 | University regulations |
| Moderation, grace marks, condonation | Rule-based grace (e.g. up to N marks to pass), moderation by board, audit trail | Removes manual result tabulation | Missing | P1 | University ordinances |
| Revaluation / re-totalling / photocopy | Online application + fee; workflow; auto-update result and notify | No counter queues | Missing | P1 | – |
| Results, SGPA, grade sheets | – | – | **Have** | – | – |
| CGPA, transcript, consolidated marksheet, degree / provisional certificate | Auto-generated, QR-verifiable | – | Partial (SGPA + certificates; CGPA/transcript/degree [verify]) | **P0** | – |
| **NAD / DigiLocker upload** | Export awards in NAD CSV template (machine-readable only; scans rejected) or push via API | Removes manual degree verification requests | Missing | **P0** | UGC mandates NAD; NAD FAQ |
| **ABC credit upload** | Push semester credits against APAAR ID to NAD-ABC portal | Required | Missing | **P0** | UGC: 2025 exam credits by 30 Jun 2026 |
| Convocation | Registration, fee, gown, seat, degree printing list | – | Missing | P2 | – |

### 2.6 Student services and welfare

| Feature | Description | Automation | Status | Pri | Compliance |
|---|---|---|---|---|---|
| **Grievance redressal** | Online grievance with category, SLA, escalation to the SGRC and then the Ombudsperson; anonymous option; status tracking | Removes complaint boxes and registers | Missing (helpdesk planned) | **P0** | UGC (Redressal of Grievances of Students) Regulations 2023: SGRC, Ombudsperson, publish contacts |
| Anti-ragging cell | Committee/squad roster, incident reporting, helpline display, undertaking compliance dashboard | – | Missing | **P0** | UGC anti-ragging regulations |
| Internal Complaints Committee (POSH) | Confidential complaint workflow | – | Missing | P1 | POSH Act 2013; UGC (gender sensitisation) regulations [verify] |
| Equal opportunity / SC-ST / PwD cells | Request and accommodation tracking | – | Missing | P2 | UGC norms; NIRF PCS metric |
| Scholarships (institutional) | Concessions, scholarships | – | **Have** (concessions) | – | – |
| **NSP / state scholarship verification** | Track applications on NSP; Institute Nodal Officer verification list from SIS data; auto-flag mismatches | Removes manual verification | Missing | P1 | NSP INO/HoI KYC, L1 verification |
| Feedback & surveys | Course feedback, teacher feedback, exit survey, employer/alumni feedback, satisfaction survey; anonymity; auto-analysis | Required for indirect CO attainment and NAAC | Missing | **P0** | NAAC (feedback metric, SSS); NBA indirect attainment |
| Health centre | Visits, prescriptions, medical leave link, insurance | – | Missing | P2 | – |
| Counselling (psychological) | Confidential booking | – | Missing | P2 | – |
| Clubs / societies / events / credits | – | – | **Have** (events + credits) | – | NEP co-curricular credits |
| NSS/NCC/sports | Enrolment, hours, certificates | – | Partial (via events) | P2 | NAAC extension activities |

### 2.7 Placements, internships, alumni

| Feature | Description | Automation | Status | Pri | Compliance |
|---|---|---|---|---|---|
| Placement drives | Company registration portal, job posts, eligibility filter (CGPA, backlogs), auto-shortlist, rounds, offers | Removes spreadsheet shortlists | Missing (planned) | P1 | NIRF GO (placement + median salary); NAAC Criterion 5 |
| Internships | Internship applications, NOC, mentor evaluation, credits | – | Missing | P1 | AICTE mandatory internships [verify]; NEP |
| Resume builder / student portfolio | Auto-filled from academic record | – | Missing | P2 | – |
| Higher-studies tracking | Record GATE/GRE/admissions | – | Missing | P1 | NIRF GO (higher studies) |
| Alumni portal | Registration, directory, events, donations, mentoring, alumni feedback | – | Missing | P2 | NAAC alumni engagement metric; Samarth has an Alumni Portal |

### 2.8 HR and staff lifecycle

| Feature | Description | Automation | Status | Pri | Compliance |
|---|---|---|---|---|---|
| Staff directory, roles, digital ID card | – | – | **Have** | – | – |
| Recruitment | Online job posting, application, screening per UGC/AICTE qualification rules, interview scheduling, selection committee, offer | No paper applications | Missing | P1 | UGC/AICTE faculty qualification norms |
| Onboarding | Document collection, account provisioning, ID, email, policies acknowledgement | Auto-provision accounts | Partial (account creation) | P1 | – |
| Service book / employee records | Qualifications, experience, increments, promotions | – | Missing | P1 | AISHE teacher data (TIF); AICTE faculty data [verify] |
| Leave | – | – | **Have** | – | – |
| **Payroll** | Salary structures (UGC/AICTE pay scales or private), LOP from attendance, arrears, EPF/ESI/PT/LWF, TDS, payslips, bank file | Removes monthly manual payroll | Missing | **P0** | EPF (ECR), ESIC, state PT, TDS (Form 16 / new forms from April 2026 [verify]) |
| Appraisal / CAS / API scores | Faculty self-appraisal, research and publication data, auto-scoring | – | Missing | P1 | UGC CAS (Career Advancement Scheme); feeds NAAC/NIRF research data |
| Faculty research / publications | Publications, projects, patents, consultancy, with DOI/Scopus import | Auto NIRF RP data | Missing | P1 | NIRF RP/RPII; NAAC Criterion 3 |
| Training / FDP records | – | – | Missing | P2 | NAAC Criterion 6 |
| Exit / full and final settlement | Clearance checklist across library, accounts, labs | Auto no-dues | Missing | P2 | – |

### 2.9 Finance and accounts

| Feature | Description | Automation | Status | Pri | Compliance |
|---|---|---|---|---|---|
| Fee heads, structures, invoices, concessions, late fees, receipts, dues | – | – | **Have** | – | – |
| **Payment gateway (Razorpay/PayU/Cashfree/bank)** | Online fee payment with signed webhooks, idempotency, auto-receipt, auto-reconciliation with settlement reports | Removes the counter and manual reference verification | Missing (stub returns 501) | **P0** | RBI payment-aggregator rules (via the PG) |
| UPI dynamic QR / intent | Per-invoice QR with amount and reference | – | Missing | P0 | NPCI UPI |
| E-mandate / UPI AutoPay instalments | Auto-debit instalments | Removes reminders | Missing | P2 | RBI E-mandate Framework 2026 (₹15,000 no-AFA cap; 24 h pre-debit notice) [verify] |
| Automated dues reminders | Schedule: T-7, T-1, overdue; escalate to parent; block hall ticket on rule | – | Partial (dues reports + hall-ticket fee eligibility; no outbound reminders) | P0 | – |
| Refunds | Workflow, auto-calculate per refund policy | – | Missing | P1 | UGC refund policy for cancelled admissions [verify] |
| **General ledger / accounts** | Chart of accounts, vouchers auto-posted from fees, wallet, payroll, purchases; bank reconciliation; trial balance, I&E, balance sheet | Removes double entry into Tally | Missing | P1 | Audit; trust/society accounts |
| Tally integration | Push vouchers as XML to TallyPrime (HTTP port 9000) or export | For colleges that keep Tally | Missing | P1 | – |
| GST invoicing | GSTIN, HSN/SAC, tax for taxable supplies (third-party canteen, rentals, consultancy, some auxiliary services); e-invoice IRN if turnover > ₹5 cr | Correct invoices automatically | Missing | P1 | GST exemption (Notification 12/2017, entry 66) covers most student services; taxable supplies need invoices [verify per supply] |
| Budgeting | Department budgets, commitments, utilisation alerts | – | Missing | P2 | NIRF FRU (capex/opex data) |
| Purchase / procurement | Indent → quotation comparison → PO → GRN → invoice → payment, with approvals; GeM for government-aided institutions | Removes file movement | Missing | P1 | GFR/GeM for public institutions [verify] |
| Grants / research projects | Sanctioned grants, utilisation certificates | – | Missing | P2 | Samarth has this module |
| Campus wallet + POS | – | – | **Have** | – | RBI PPI rules may apply if the wallet is open-loop; keep it closed-loop [verify] |

### 2.10 Operations and facilities

| Feature | Description | Automation | Status | Pri | Compliance |
|---|---|---|---|---|---|
| Library: catalogue, circulation, reservations, fines, pass | – | – | **Have** | – | – |
| Library: OPAC/e-resources, RFID self-checkout, e-journal access logs | Remote access logs feed NAAC | – | Partial | P2 | NAAC Criterion 4 (library usage) |
| **Hostel** | Room allocation by rules, hostel fee, mess, in/out pass (parent approval), attendance at night, complaints | Removes registers | Missing (planned) | P1 | GST: hostel fees from the institution are exempt [verify] |
| Mess / canteen | Menu, meal plans, wallet billing, rebate on leave | – | Partial (wallet POS) | P2 | GST 5% for third-party mess [verify] |
| **Transport** | Routes, stops, vehicle, driver, live GPS (AIS-140 device), ETA alerts to parents, transport fee, boarding via RFID/QR | Removes calls about bus timings | Missing (planned) | P1 | AIS-140 GPS + panic button for school/college buses (state rules vary) [verify]; DPDP exemption for safety tracking of children |
| Assets & inventory | Asset register, tags/QR, depreciation, stock, consumables, lab equipment, AMC | – | Missing (planned) | P1 | Audit; NAAC infrastructure metrics |
| Maintenance / service desk | Tickets for electrical, IT, civil; SLA | – | Missing (planned helpdesk) | P1 | – |
| Room / facility booking | Seminar halls, labs, auditorium | Removes booking registers | Missing | P2 | – |
| Visitor management | Pre-registration, OTP/QR pass, gate log, host approval | – | Missing (ID verify exists for staff) | P2 | – |
| Gate entry logs (students/staff) | – | Partial (library gate log, ID verification) | Partial | P2 | – |
| CCTV / security integration | Incident logging; camera events (do not store face data without basis) | – | Missing | P2 | DPDP |
| Lab management | Lab schedules, experiment lists, practical records, equipment | – | Partial (lab staff + assignments) | P2 | – |
| Sports / gym | – | – | Missing | P2 | – |

### 2.11 Communication

| Feature | Description | Automation | Status | Pri | Compliance |
|---|---|---|---|---|---|
| In-app notifications, announcements | – | – | **Have** | – | – |
| **Email (transactional + bulk)** | SMTP/SES; templates; bounce handling | All automated notices actually reach people | Missing | **P0** | – |
| **SMS** | DLT-registered entity, headers and templates; OTP | – | Missing | **P0** | TRAI TCCCPR 2018: entity/PE ID, header, template ID mandatory |
| **WhatsApp Business Platform** | Utility/authentication templates (fees due, attendance, results); opt-in | Highest-reach channel in India | Missing | P1 | Meta template categories; per-message pricing |
| Push notifications / installable app | PWA or native app push | – | Missing | P1 | – |
| Notification preferences & quiet hours | – | – | **Have** (user preferences) | – | – |
| Multilingual messages | Templates in English + regional language | – | Missing | P2 | – |
| Circulars with read receipts | Track acknowledgement | – | Partial | P2 | – |

### 2.12 Governance, quality (IQAC) and administration

| Feature | Description | Automation | Status | Pri | Compliance |
|---|---|---|---|---|---|
| **Generic workflow engine** | Configurable multi-step approvals (by role, department, amount), SLA timers, auto-escalation, delegation when the approver is on leave, mobile approve/reject | The heart of "no manual work" | Missing (hard-coded chains in leave/certificates) | **P0** | – |
| **Scheduler / rules engine** | Cron jobs + "when X then Y" rules (e.g. attendance < 75% → notify mentor and parent) | – | Partial (session auto-close sweeper only) | **P0** | – |
| E-office / file tracking | Digital files, noting, movement, closure | Removes physical files | Missing | P2 | Samarth "File Management & Tracking" |
| E-signature | Aadhaar eSign or DSC on certificates, offer letters, minutes | No wet signatures | Missing | P1 | IT Act + CCA eSign API |
| Committees & meetings | Committee master, agenda, minutes, action-taken tracking | – | Missing | P2 | NAAC (governance evidence); statutory bodies (Governing Body, Academic Council, BoS) |
| IQAC workspace | Metric-wise evidence collection; AQAR builder auto-filled from system data; SSR | Removes months of AQAR compilation | Missing | **P1** (P0 if NAAC due) | NAAC AQAR (online only, yearly) |
| NIRF data workspace | Auto-compute SS, FSR, FQE, FRU, GO (placement, median salary, PhD), OI (RD, WD, ESCS, PCS) | – | Missing | P1 | NIRF DCS |
| AISHE DCF export | DCF-II (college) / DCF-III (standalone) data as of 30 September; teacher information format | – | Missing | **P0** | AISHE yearly |
| UGC/AICTE public disclosure page | Auto-published public page (no login, searchable) with mandated items | – | Missing | P1 | UGC Public Self-Disclosure Guidelines 2024; AICTE mandatory disclosure |
| RTI management | Requests, deadlines | – | Missing | P2 | RTI Act (for public/aided institutions) |
| Document management | Versioned repository, tags, retention | – | Partial (uploads/verification) | P2 | – |
| Audit logs | – | – | **Have** | – | CERT-In 180-day log retention |
| Affiliation (university stage) | Manage affiliated colleges, inspections | – | Missing | P2 | When it becomes a university |

### 2.13 Analytics and AI

| Feature | Description | Automation | Status | Pri | Compliance |
|---|---|---|---|---|---|
| Role dashboards | – | – | **Have** | – | – |
| Early-warning / dropout risk | Combine attendance, internal marks, LMS activity, fee dues, leave; risk score; auto-alert mentor; intervention log | Proactive instead of manual review | Missing | P1 | DPDP: profiling of children needs care |
| AI assistant / chatbot | RAG over policies, timetable, fees, results; answers students, parents, applicants; escalates to a ticket | Cuts front-office queries | Missing (planned) | P1 | DPDP; must not expose other students' data |
| AI for faculty | Question generation tagged to CO/Bloom, rubric drafting, feedback summarisation | – | Missing | P2 | – |
| Report builder | Ad-hoc reports and exports | – | Partial (module reports, CSV) | P1 | – |
| Accreditation analytics | Trend dashboards for NAAC/NIRF metrics | – | Missing | P1 | – |

### 2.14 Platform, security and integration

| Feature | Description | Status | Pri | Compliance |
|---|---|---|---|---|
| Responsive web (phone/tablet/desktop), dark mode | – | **Have** | – | – |
| PWA / native mobile app with push + offline cache | Offline view of timetable, ID card, hall ticket; queued attendance | Missing | P1 | – |
| MFA (TOTP/OTP) for staff and admin | – | Missing | **P0** | DPDP "reasonable security safeguards" |
| SSO (Google Workspace / Microsoft 365, SAML/OIDC) | One login; auto-provision institutional email | Missing | P1 | – |
| **DPDP compliance toolkit** | Consent records (biometrics, marketing), privacy notice, data-principal rights requests (access/correct/erase), retention schedules, breach-notification runbook (Board within 72 h [verify]) | Partial (face consent + withdrawal exists) | **P0** | DPDP Act 2023; DPDP Rules 2025 (phased over 18 months); Rule 12 / Fourth Schedule exemptions for educational institutions [verify text] |
| Backups, PITR, DR, uptime monitoring | Automated encrypted backups, restore drills, status page | Missing (README says "back up daily") | **P0** | CERT-In 6-hour incident reporting; logs 180 days; NTP sync |
| Multi-campus / multi-institution tenancy | Campus dimension on all data | Missing | P2 (P1 if a university is planned) | – |
| Multilingual UI (i18n) | Hindi + regional language | Missing (locale formatting only) | P2 | – |
| Accessibility (WCAG 2.1 AA) | Screen-reader, contrast, keyboard | Unknown/partial | P1 | RPwD Act 2016; GIGW for government-linked institutions [verify] |
| Open API + webhooks for integrations | – | Partial (REST API; no outbound webhooks) | P1 | – |
| Biometric/RFID device integration | eSSL/ZKTeco-style devices for staff | Missing | P1 | – |
| File storage on object storage + antivirus scanning | – | Missing (local `storage/uploads`) | P1 | – |

---

## 3. Indian regulatory and integration checklist

Each entry lists what the software must produce or do. Items are ordered by how soon they bite.

| # | Requirement | Who / where | What the software must do | Frequency / deadline |
|---|---|---|---|---|
| 1 | **APAAR ID / Academic Bank of Credits** | MoE, UGC; abc.gov.in, NAD-ABC portal | Store each student's 12-digit APAAR ID (Aadhaar/DigiLocker-linked). After results, export or push credits per course per student against the APAAR ID. The ERP can integrate with NAD for real-time upload. Credits stay valid for up to 7 years. | Every result cycle. UGC: credits for all 2025 exams uploaded by **30 June 2026** (PIB). |
| 2 | **NAD / DigiLocker awards** | NAD (nad.digilocker.gov.in), UGC | Register the institution (Nodal Officer). Upload degrees, diplomas, marksheets as **machine-readable CSV in the NAD template**; scanned PDFs are not accepted. A secure API exists for bulk data. Corrections are re-uploaded with status "M". Legacy digitisation is the institution's job. | Every result and convocation. |
| 3 | **DigiLocker issuer / requester** | NeGD, API Setu | Issuer APIs (Push URI, Pull URI, Pull Doc) to publish certificates (bonafide, TC) into students' lockers. Requester API to *pull* applicants' marksheets with consent during admission. | Ongoing |
| 4 | **AISHE** | MoE (aishe.gov.in) | DCF-II (college) or DCF-III (standalone): basic info, programmes, enrolment by programme, gender, category, PwD, minority, foreign students, hostel residents; examination results; teaching staff (individual details, incl. contractual, via Teacher Information Format); non-teaching staff; finance; infrastructure; scholarships. Reference date **30 September**. | Yearly |
| 5 | **NAAC AQAR / SSR** | NAAC (IQAC) | AQAR is **online-only** (since 2019), one per year, and locked after submission. Metrics need quantitative data (QnM) plus evidence uploads, consistent with the Extended Profile. The system should keep evidence (attendance, feedback, events, MoUs, publications, placements) linked to each metric. NAAC is moving to binary accreditation, then maturity-based levels, and "One Nation One Data" cross-checks with AISHE/NIRF, so consistency matters. | Yearly AQAR; SSR per cycle |
| 6 | **NBA (engineering programmes)** | NBA SAR | CO/PO/PSO mapping, direct + indirect attainment, course files, feedback analysis, placement and higher-study data | Per accreditation cycle |
| 7 | **NIRF** | NIRF DCS | TLR (SS, FSR with emphasis on permanent faculty, FQE, FRU: capital and operational expenditure); RP (publications, IPR, projects); GO (placement/higher studies, university exam pass rate, median salary over 3 years, PhD graduates); OI (region diversity, women diversity, ESCS = students with full fee reimbursement, PCS facilities); PR via a separate perception survey. Exact formulas vary by category and year. | Yearly |
| 8 | **Anti-ragging** | UGC regulations; antiragging.in / amanmovement.org | Every student **and** parent files an online undertaking **every academic year**. Institutions must have a **mandatory field for the undertaking reference number** in admission forms. Display helpline 1800-180-5522; maintain committee/squad records. | Each academic year |
| 9 | **Student grievances** | UGC (Redressal of Grievances of Students) Regulations 2023 (notified 11 Apr 2023) | Online grievance submission and tracking; Students' Grievance Redressal Committee(s) with women/SC/ST/OBC representation; escalation to the university Ombudsperson; SGRC/Ombudsperson contacts **published on the website**. Strict disposal timelines [verify exact days]. | Ongoing |
| 10 | **Public self-disclosure** | UGC Guidelines 2024 (circulated 10 June 2024); AICTE mandatory disclosure | Public web pages (no login, searchable) with mandated information: statutes, accreditation status, administration, academics, fees, faculty, infrastructure. Generate these automatically from system data. | Keep current; UGC has listed non-compliant universities |
| 11 | **NSP scholarships** | scholarships.gov.in | Institute KYC (INO + HoI with Aadhaar, AISHE code); INO does L1 verification of student applications (eligibility + enrolment). The ERP should give the INO a verification worksheet (enrolment, attendance, fee, category) and record outcomes. | Per scholarship cycle |
| 12 | **DPDP Act 2023 + Rules 2025** | MeitY; Data Protection Board | Notice + consent records; verifiable parental consent for under-18s, except where the Fourth Schedule exempts educational institutions for academic, safety and tracking purposes (conditions apply [verify text]); security safeguards; **breach intimation to the Board (detailed report within 72 h)** and to affected people; retention limits; rights requests; grievance officer contact. Biometrics (face) need explicit consent, minimisation and deletion. Obligations phase in over 18 months from Nov 2025. | Continuous |
| 13 | **CERT-In Directions (28 Apr 2022)** | CERT-In | Report specified cyber incidents **within 6 hours**; keep ICT logs for a rolling **180 days in India**; sync clocks to NIC/NPL NTP. Applicability to every college is debated, but it is a sensible baseline. | Continuous |
| 14 | **SMS (TRAI TCCCPR 2018 / DLT)** | Telecom DLT portals | Register the institution as a Principal Entity; register headers (sender IDs) and **content templates**; every SMS carries PE ID + template ID; header suffix rules since 2025. | Before first SMS |
| 15 | **WhatsApp Business Platform** | Meta | Pre-approved templates by category (utility, authentication, marketing); per-message pricing since 1 July 2025; recipient opt-in. | Before first message |
| 16 | **Payments** | RBI (via payment aggregator); NPCI | Use an RBI-authorised PA/PG; verify webhook HMAC signatures over the raw body; handle duplicate/out-of-order events idempotently; daily settlement reconciliation. Recurring debits follow the RBI E-mandate Framework 2026 (AFA at registration; ≤ ₹15,000 without repeat OTP; pre-debit notice) [verify]. | Before going live |
| 17 | **GST** | CBIC | Most services *by* an educational institution *to* its students, faculty and staff are exempt (Notif. 12/2017, entry 66). Food served by the institution itself is covered per CBIC circular. Third-party canteen/mess, rentals, consultancy etc. may be taxable. E-invoice (IRN) is mandatory above ₹5 cr aggregate turnover for B2B. The system needs GSTIN, SAC codes and tax lines on taxable invoices. | Per invoice |
| 18 | **Payroll statutory** | EPFO, ESIC, state PT, Income Tax | ECR file for EPF; ESIC contribution file; PT by state; TDS on salary with quarterly return and annual certificate (new form numbers from April 2026 reported [verify]); payslips. | Monthly / quarterly / yearly |
| 19 | **E-signature** | CCA (IT Act) | Aadhaar eSign via a licensed ESP (ASP signs requests) or DSC, for certificates, offer letters, minutes. | Optional but removes wet signatures |
| 20 | **Online / proctored exams** | UGC ODL & Online Programmes Regulations 2020 | Learner authentication at enrolment and assessment; end-term exams in a proctored environment for online programmes. Not required for regular on-campus programmes, but a useful benchmark. [verify current text] | If credit-bearing online exams are run |
| 21 | **Transport safety** | MoRTH AIS-140; state school-bus rules | AIS-140 approved GPS with panic button on public-service/institution buses. The ERP should ingest GPS feeds and panic alerts. [verify applicability to college buses in the state] | Per vehicle |
| 22 | **Multiple entry / exit (NEP 2020)** | UGC 2021 guidelines; UGC 2025 regulations | Credit-based exit awards (certificate after year 1, diploma after year 2, degree after year 3, honours after year 4). The system must compute eligibility from credits and issue the right award; credits redeemed in ABC. | Per exit/entry |

---

## 4. What cannot be 100% automated, and the best online substitute

| Activity | Why it can't be fully online | Best substitute / maximum automation |
|---|---|---|
| **High-stakes written exams** | Identity and integrity at scale; regulators and universities expect supervised end-term exams | Keep physical halls but automate everything around them: online registration and fees, auto seating, QR hall tickets, invigilator duty allocation, QR attendance in the hall, then **scan answer scripts and use on-screen evaluation** (masked, question-wise, auto-totalled, double valuation). For internals and quizzes, use online tests with a lockdown browser (Safe Exam Browser), randomised question banks, webcam proctoring and face-match. Use OMR for objective papers. |
| **Practicals / labs / viva** | Physical skills and equipment | Online lab manuals, pre-lab quizzes, slot booking, QR attendance, faculty marks rubric on a tablet in the lab, video-recorded viva for moderation, virtual labs (e.g. MoE Virtual Labs) for pre-work. |
| **Physical attendance proof** | Face matching cannot prove presence (README notes this); spoofing | Rotating QR + face + liveness. Optionally add BLE/Wi-Fi presence or geofence. Accept a small residual risk and use audit trails. |
| **Cash payments** | Some families and vendors still use cash | Make UPI the default. Where cash remains, use a counter with an instant digital receipt and day-end auto-reconciliation against the cash book; cap cash amounts. |
| **Original document verification** | Some originals (migration certificate, gap affidavit) are not in DigiLocker | Pull everything possible from DigiLocker. For the rest, upload scans and verify once at reporting, with checklist sign-off recorded digitally. |
| **Signatures on legal documents** | Some bodies still need wet signatures | Aadhaar eSign / DSC plus QR verification page (already built for certificates). |
| **Hostel, transport, security, maintenance work** | Physical services | Digitise requests, assignments, check-ins (QR/RFID), GPS and SLAs. The service itself stays human. |
| **Counselling, mentoring, grievance hearings, ragging inquiries** | Human judgement, confidentiality | Online booking, case files, video meetings, deadlines and escalation. Decisions remain human and must be recorded. |
| **Committee decisions, faculty selection interviews** | Statutory bodies decide | E-agenda, video meetings, e-voting/approval, auto-minutes drafts (AI) approved by the convenor, e-signed minutes. |
| **Regulatory portal submissions** (AISHE, NAAC, NIRF, NSP) | Portals are government-run; most accept web forms or CSV, not APIs | Generate ready-to-upload files and filled worksheets from system data. A human submits and confirms. Use APIs where they exist (NAD, ABC, DigiLocker). |
| **Placement interviews, internships** | Employer-driven | Company portal, auto-shortlist, interview scheduling, video interviews, offer tracking. |
| **Convocation / physical degree** | Ceremony | Online registration, NAD upload so the digital degree is legally valid; print queue for the physical copy. |

**Rule of thumb:** automate the **workflow, data and decisions-by-rule**. Keep humans for **judgement, physical service and final accountability**, and make every human step a one-click, logged, deadline-tracked task.

---

## 5. Phased roadmap (next three phases)

The order is chosen by value per effort and by what unblocks everything else. Effort estimates are rough.

### Phase 1: Automation backbone and money (pilot-ready), about 8–10 weeks

1. **Outbound channels (email first, then SMS via DLT, then WhatsApp templates)** behind `core/notify.js`, with a template registry, per-channel preferences, delivery logs and retries. Unblocks password reset, OTP, applicant updates and all reminders.
2. **Payment gateway** (Razorpay/PayU/Cashfree) through the existing `finance/gateway.js` seam: orders, checkout, HMAC-verified webhooks over the raw body, idempotent processing, auto-receipt, daily settlement reconciliation. Covers fees, application fee, exam fee and wallet top-up.
3. **Scheduler + rules engine:** durable job queue (e.g. pg-boss on PostgreSQL) for reminders (fee dues T-7/T-1/overdue, attendance shortage, assignment deadlines, leave pending > N hours), escalations and report snapshots.
4. **Generic workflow engine:** configurable approval definitions (steps by role, department or amount), SLA timers, auto-escalation, delegation. Migrate leave and certificates onto it, then reuse it for everything after.
5. **Statutory identifiers:** APAAR/ABC ID, anti-ragging undertaking reference (student + parent, per year), AISHE-required student fields (category, PwD, minority, domicile).
6. **Academic calendar + promotion/rollover + regulation-versioned curriculum** (credits, CBCS electives).
7. **Security baseline:** MFA for staff/admin, automated encrypted backups + restore drill, log retention ≥ 180 days, NTP, DPDP privacy notice, consent register and rights-request form.

### Phase 2: Compliance and academic quality, about 10–12 weeks

1. **Grievance & helpdesk** following the UGC 2023 regulations (SGRC, Ombudsperson escalation, SLAs, public contacts). Reuse the same ticketing for maintenance/IT.
2. **Feedback & survey engine** (course/teacher feedback, exit, alumni, employer, SSS), anonymised, auto-analysed.
3. **OBE module:** CO/PO/PSO definitions, mapping matrix, question-to-CO tagging in exam and LMS marks entry, direct + indirect attainment with configurable weights, gap actions, NBA-style reports.
4. **Exam completion:** exam registration + fee, seating plan, CGPA, transcript, provisional and degree certificates, revaluation/re-totalling workflow, moderation and grace rules.
5. **NAD CSV export + ABC credit export** (then API push once onboarded), DigiLocker issuer for certificates.
6. **Regulatory report pack:** AISHE DCF-II worksheet, NAAC AQAR metric workspace with evidence links, NIRF data computation, UGC public self-disclosure page.
7. **Payroll & HR core:** salary structures, staff attendance/biometric import, LOP, EPF ECR, ESIC, PT, TDS, payslips, bank transfer file; service book.

### Phase 3: Operations, intelligence and scale, about 12+ weeks

1. **Accounts:** general ledger with auto-posting from fees, wallet and payroll; bank reconciliation; Tally XML export; GST-compliant invoices for taxable supplies; budgets.
2. **Purchase & inventory & assets** (indent → PO → GRN → payment; asset tags; stock).
3. **Planned modules:** hostel (allocation, out-pass with parent approval, mess billing via wallet), transport (routes, GPS ingestion, ETA alerts, transport fee), placements & internships (company portal, eligibility auto-shortlist, offers → NIRF GO data), alumni.
4. **Online assessment:** question bank (CO/Bloom tagged), auto-graded quizzes, Safe Exam Browser support, proctoring integration; later, on-screen evaluation.
5. **AI:** early-warning risk score with mentor workflow; RAG assistant for students, parents and applicants (scoped to the user's own data, escalates to helpdesk); AI-drafted minutes and question generation.
6. **Platform:** PWA with push and offline ID card/timetable/hall ticket; SSO with Google Workspace / Microsoft 365; i18n (Hindi + regional); WCAG 2.1 AA audit; multi-campus tenancy if moving to university status; recruitment and appraisal (CAS) modules.

---

## 6. Sources

### Pages fetched and read in full

- Samarth eGov, *About* (41 modules across 5 domains): https://samarth.edu.in/about/
- Fedena feature tour (22 core and 39 add-on modules): https://fedena.com/feature-tour
- NAD (DigiLocker) FAQ (registration, CSV-only uploads, API for bulk, corrections, verification): https://nad.digilocker.gov.in/faq
- DPDP Rules, Rule 12 commentary: https://dpdpa.com/dpdparules/rule12.html
- Wikipedia, National Institutional Ranking Framework (parameters and weights): https://en.wikipedia.org/wiki/National_Institutional_Ranking_Framework

Two pages blocked automated fetching (HTTP 403): the PIB APAAR factsheet https://www.pib.gov.in/FactsheetDetails.aspx?id=150693 and the NIRF 2025 Colleges framework https://www.nirfindia.org/nirfpdfcdn/2025/framework/Colleges.pdf. Details attributed to them come from search-result extracts.

### Pages seen through search-result extracts (titles and snippets read; not opened in full)

**Regulatory: ABC, APAAR, NAD, DigiLocker**
- https://static.pib.gov.in/WriteReadData/specificdocs/documents/2026/jun/doc2026630905701.pdf
- https://education.gov.in/sites/upload_files/mhrd/files/nep/APAARID.pdf
- https://news.careers360.com/academic-bank-credits-abc-apaar-id-login-digilocker-1800-institutions-30-percent-upload-aadhaar-problems-ncrf-education-ministry/amp
- https://nad.digilocker.gov.in/user_manual
- https://img1.digitallocker.gov.in/assets/img/Digital%20Locker%20Authorized%20Partner%20API%20Specification%20v1.11.pdf
- https://cf-media.api-setu.in/resources/Requester-APISpecification-V1_12.pdf
- https://img1.digitallocker.gov.in/circulars/termsofuse/DigiLocker-Terms-of-Use-Issuer-june-2025.pdf

**Regulatory: NAAC, NIRF, AISHE, AICTE, UGC**
- https://mjpru.ac.in/pdf/pdf_image/IQAC_FAQ-for-AQAR.pdf
- https://www.jmc.edu/images/files/SOP-for-AQAR-and-SSR-Revised-13-09-2021.pdf
- https://news.careers360.com/naac-grade-binary-accreditation-anil-sahasrabudhe-university-one-nation-one-data-netf-nba-nirf-2025-ranking-klef-apaar-nep-iit-nit
- https://news.careers360.com/naac-accreditation-reforms-binary-multi-level-two-stage-implementation-universities-education-ministry-radhakrishnan-committee-report/amp
- https://nirfindia.org/nirfpdfcdn/2024/framework/Engineering.pdf
- https://arxiv.org/pdf/2110.09050
- https://aishe.nic.in/aishe/BlankDCF/DCF-2%20College.pdf
- https://education.gov.in/sites/upload_files/mhrd/files/Iinstructn-Colleges_2.pdf
- https://aicte.gov.in/sites/default/files/MDisclosure.pdf
- https://pib.gov.in/PressReleasePage.aspx?PRID=1983013
- https://news.careers360.com/ugc-issues-guidelines-on-public-self-disclosure-heis-urges-colleges-maintain-functional-website
- https://www.ugc.gov.in/Guideline
- https://antiragging.in/assets/pdf/information/english/How_can_I_use_on_line_affidavits.pdf
- https://news.careers360.com/ugc-revises-online-anti-ragging-affidavit-filling-procedure-mandatory-for-students-submit-check-steps-here
- https://news.careers360.com/ugc-asks-colleges-make-it-mandatory-for-students-parents-submit-anti-ragging-undertaking-every-year/amp
- https://thc.nic.in/Central%20Governmental%20Regulations/University%20Grant%20Commission%20(Redressal%20of%20Grievances%20of%20Students)%20Regulations,%202023.pdf
- https://news.careers360.com/ugc-asks-universities-form-committee-appoint-ombudsperson-redress-student-grievances
- https://periyaruniversity.ac.in/DEB/Regulations-2020%20Eng%20Ver.pdf
- https://en.vikaspedia.in/education/policies-and-schemes/ugc-(online-courses)-regulations-2018
- https://news.careers360.com/ugc-draft-multiple-entry-exit-guidelines-ug-pg-students-abc-apaar-id-fyup-courses-nep-naac-universities-credits-degree-learning
- https://thc.nic.in/Central%20Governmental%20Regulations/University%20Grant%20Commission%20(Minium%20Standards%20of%20Instrcution%20for%20the%20Grant%20of%20Graduate%20Degree%20and%20Postgraduate%20Degree)%20Regulations,%202025.pdf

**Regulatory: scholarships**
- https://scholarships.gov.in/public/userManual/NSPInstituteKYCRegistrationUserManualV1.2.pdf
- https://scholarships.gov.in/public/FAQ/NSPInstituteFAQV1.7.pdf

**Regulatory: data protection and cybersecurity**
- https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf
- https://www.khaitanco.com/sites/default/files/2025-11/ERGO%20-%20Digital%20Personal%20%20Data%20Protection%20Rules%20-%2015%20November%202025.pdf
- https://www.storyboard18.com/digital/dpdp-rules-carve-out-key-exemptions-for-healthcare-providers-schools-and-childcare-services-processing-childrens-data-84208.htm
- https://www.livelaw.in/articles/dpdp-child-data-rules-demand-edtech-platforms-555317
- https://www.internetsociety.org/wp-content/uploads/2022/06/IIB-India-CERT-In-Directions-2022.pdf
- https://www.linklaters.com/en/insights/blogs/digilinks/2022/may/india-new-and-onerous-cyber-security-framework-and-breach-reporting-obligations

**Regulatory: GST, payments, messaging, eSign, transport, payroll**
- https://www.gstcouncil.gov.in/sites/default/files/e-version-gst-flyers/GST_Education_Services.pdf
- https://gstcouncil.gov.in/sites/default/files/2024-06/circular-cgst-85.pdf
- https://gstcouncil.gov.in/sites/default/files/2024-06/circularno-28-gst.pdf
- https://cbic-gst.gov.in/pdf/press-release/press-release-dt-13.07.2017.pdf
- https://tallysolutions.com/gst/e-invoicing-threshold/
- https://rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=13374
- https://www.businesstoday.in/personal-finance/news/story/rbi-caps-recurring-payments-at-rs15000-without-otp-under-new-e-mandate-framework-526759-2026-04-21
- https://razorpay.com/docs/webhooks/validate-test.md
- https://dev.to/buildbyravirai/razorpay-webhooks-done-right-2026-signature-verification-idempotency-and-reconciliation-a9m
- https://trai.gov.in/sites/default/files/Direction_20082024.pdf
- https://www.plivo.com/docs/sms/concepts/dlt-registration-process
- https://help.zoho.com/portal/en/kb/campaigns/user-guide/settings/sms/articles/sending-bulk-sms-to-indian-contacts
- https://developers.facebook.com/docs/whatsapp/pricing
- https://www.cca.gov.in/sites/files/pdf/esign/eSign-APIv3.3.pdf
- https://cca.gov.in/sites/files/pdf/esign/esignbrochure1.5.pdf
- https://blog.fleetx.io/blog-ais140-guide/
- https://loconav.com/blog/ais-140-revamping-indian-transport-sector/
- https://www.zoho.com/in/payroll/academy/taxes-and-compliance/automating-statutory-compliance.html
- https://hrone.cloud/blog/statutory-compliance-software/

**Products and benchmarks**
- https://samarth.edu.in/product-guide/
- https://fedena.com/feature-tour/addon-modules
- https://www.fedena.com/feature-tour/hostel-management-system
- https://camu-website.web.app/simplified-accreditation
- https://camu-website.web.app/college-management-erp-software
- https://iitms.co.in/products/university-administration-and-information-management-system
- https://www.iitms.co.in/products/naac-accreditation
- https://www.iitms.co.in/university-erp/outcome-based-education/
- https://openeducat.org/features/
- https://github.com/openeducat/openeducat_erp
- https://www.workday.com/content/dam/web/en-us/documents/datasheets/datasheet-workday-student.pdf
- https://doc.workday.com/admin-guide/en-us/student/setup-considerations--workday-student.html
- https://docs.oracle.com/cd/G11181_01/cs92pbr35/eng/cs/lsfn/CampusSolutionsOverview-ab58bf.html
- https://www.ellucian.com/assets/emea-ap/solution-sheet/banner-student.pdf
- https://www.anthology.com/products/enterprise-operations/student-information-and-enterprise-resources/anthology-student/capabilities
- https://www.trustradius.com/compare-products/campusnexus-student-vs-jenzabar-one
- https://www.entab.in/school-management-software.html
- https://docs.moodle.org/en/Safe_Exam_Browser
- https://moodle.com/functionality-with-moodle/moodle-and-proctoring
- https://www.1edtech.org/standards/lti
- https://www.imsglobal.org/about/k12/oneroster-and-lti-advantage
- https://help.tallysolutions.com/xml-integration/
- https://help.tallysolutions.com/integration-initiated-from-tally/

**OBE, evaluation, analytics, AI**
- https://curaj.ac.in/sites/default/im/Steps%20for%20CO-PO%20attainment%20process.pdf
- https://kitsw.ac.in/academics/OBE/po_pso_calculating_process.pdf
- https://mkce.ac.in/files/policies/OBE%20Policy.pdf
- https://www.ijert.org/automating-course-outcomes-assessment-a-django-based-approach-for-enhanced-program-outcome-alignment
- https://www.Wikipedia.org/wiki/E-marking
- https://www.deccanherald.com/india/karnataka/evaluation-from-home-no-remote-possibility-now-as-kuvempu-university-scripts-success-tale-3614892
- https://www.pressreader.com/india/hindustan-times-lucknow/20160701/281788513374621
- https://news.careers360.com/cbse-2026-class-12-on-screen-marking-system-portal-onmark-co-in-teacher-student-reaction-osm-bias-risk-glitch-paper-scan-errors
- https://www.oecd.org/en/publications/oecd-digital-education-outlook-2021_589b283f-en/full-report/component-12.html
- https://link.springer.com/article/10.1186/s41239-022-00371-5
- https://arxiv.org/pdf/2412.09483v1.pdf
- https://dts.ucla.edu/newsroom/ai-in-action-transforming-uclas-enrollment-management-support-with-bruinchat
- https://iris.polito.it/handle/11583/2996042
- https://research.polyu.edu.hk/en/publications/facilitating-university-admission-using-a-chatbot-based-on-large-/

### Caveats

- Vendor capability claims (Camu "88% NAAC/NBA compliance", MasterSoft, OpenEduCat AI proctoring) are self-reported marketing and were not independently verified.
- These details are reported by secondary sources and should be checked against primary texts before building compliance logic:
  - DPDP Fourth Schedule conditions
  - new TDS form numbers (Form 130/138)
  - exact UGC grievance disposal timelines
  - RBI e-mandate thresholds
  - AIS-140 applicability to college buses
  - the GST treatment of specific campus supplies
