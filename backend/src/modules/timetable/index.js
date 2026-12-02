const express = require("express");
const { query } = require("../../db");
const { validate, z, id, idParam, nonEmpty } = require("../../core/validate");
const { ok } = require("../../core/http");
const { mountCrud } = require("../../core/crud");
const { requirePermission, withScope } = require("../../middleware/authorize");
const service = require("./timetable.service");

const router = express.Router();
router.use(withScope);

const READ = ["timetable.read", "timetable.manage"];
const WRITE = "timetable.manage";
const time = z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/, "Expected HH:MM");

mountCrud(router, {
    path: "/periods",
    table: "periods",
    entity: "period",
    readPerm: READ,
    writePerm: WRITE,
    columns: { periodNo: "period_no", label: "label", startTime: "start_time", endTime: "end_time", isBreak: "is_break" },
    createSchema: z.object({
        periodNo: z.coerce.number().int().min(1).max(20),
        label: nonEmpty.max(30),
        startTime: time,
        endTime: time,
        isBreak: z.boolean().optional(),
    }),
    list: async () => (await query("SELECT * FROM periods ORDER BY period_no")).rows,
});

mountCrud(router, {
    path: "/classrooms",
    table: "classrooms",
    entity: "classroom",
    readPerm: READ,
    writePerm: WRITE,
    columns: { name: "name", building: "building", capacity: "capacity", type: "type" },
    createSchema: z.object({
        name: nonEmpty.max(40),
        building: z.string().trim().max(60).optional(),
        capacity: z.coerce.number().int().min(1).max(1000).optional(),
        type: z.enum(["lecture", "lab", "seminar"]).optional(),
    }),
    list: async () => (await query("SELECT * FROM classrooms ORDER BY name")).rows,
});

router.get("/me", requirePermission(...READ), async (req, res) => ok(res, await service.myTimetable(req)));

router.get("/sections/:id", requirePermission(...READ), validate({ params: idParam }), async (req, res) =>
    ok(res, await service.sectionTimetable(req, req.params.id))
);

router.put(
    "/slots",
    requirePermission(WRITE),
    validate({
        body: z.object({
            sectionId: id,
            dayOfWeek: z.coerce.number().int().min(1).max(7),
            periodId: id,
            subjectId: id,
            facultyId: id.optional(),
            classroomId: id.nullable().optional(),
        }),
    }),
    async (req, res) => ok(res, await service.upsertSlot(req, req.body))
);

router.delete("/slots/:id", requirePermission(WRITE), validate({ params: idParam }), async (req, res) =>
    ok(res, await service.deleteSlot(req, req.params.id))
);

router.post("/validate", requirePermission(...READ), validate({ body: z.object({ sectionId: id.optional() }) }), async (req, res) =>
    ok(res, await service.validateTimetable(req.body.sectionId))
);

router.post(
    "/generate",
    requirePermission(WRITE),
    validate({ body: z.object({ sectionId: id, clearExisting: z.boolean().optional() }) }),
    async (req, res) => ok(res, await service.generate(req, req.body))
);

router.post("/sections/:id/publish", requirePermission(WRITE), validate({ params: idParam }), async (req, res) =>
    ok(res, await service.publish(req, req.params.id))
);
router.delete("/sections/:id/publish", requirePermission(WRITE), validate({ params: idParam }), async (req, res) =>
    ok(res, await service.unpublish(req, req.params.id))
);

module.exports = {
    key: "timetable",
    name: "Timetable",
    description: "Periods, classrooms, conflict-checked timetables and auto-generation",
    sortOrder: 50,
    basePath: "/timetable",
    router,
    permissions: [
        { key: "timetable.read", description: "View timetables" },
        { key: "timetable.manage", description: "Configure periods/rooms, edit, generate and publish timetables" },
    ],
};
