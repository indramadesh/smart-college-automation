// Module manifest list. To add a module: create modules/<name>/index.js exporting a manifest (or an array of
// manifests), add a migration under database/migrations, and register it here. Permissions self-register at startup.
const manifests = [
    require("./auth"),
    require("./dashboard"),
    require("./students"),
    require("./faculty"),
    require("./academics"),
    require("./attendance"),
    require("./timetable"),
    require("./lms"),
    require("./examinations"),
    require("./library"),
    require("./finance"),
    require("./wallet"),
    require("./events"),
    require("./documents"),
    require("./admissions"),
    require("./leave"),
    require("./staff"),
    require("./communication"),
    require("./users"),
    require("./system"),
].flat();

// PRD roadmap modules not built yet: listed for admins as "planned", never active.
const planned = [
    ["hostel", "Hostel", "Rooms, allocations, complaints", 64],
    ["transport", "Transport", "Vehicles, routes, allocations", 65],
    ["placements", "Placements", "Companies, jobs, applications", 66],
    ["helpdesk", "Helpdesk", "Complaints and support tickets", 68],
    ["campus", "Campus & Infrastructure", "Assets, maintenance, facility booking", 69],
    ["ai_assistant", "AI Assistant", "Permission-aware academic assistant", 72],
].map(([key, name, description, sortOrder]) => ({ key, name, description, sortOrder }));

module.exports = { manifests, planned };
