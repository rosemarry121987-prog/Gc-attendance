require("dotenv").config();

const express = require("express");
const session = require("express-session");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "100kb" }));

app.use(session({
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        sameSite: "strict",
        secure: false,
        maxAge: 24 * 60 * 60 * 1000
    }
}));

app.use(express.static(path.join(__dirname, "public")));

const dataFile = path.join(__dirname, "attendance.json");
const historyFile = path.join(__dirname, "history.json");
const profilesFile = path.join(__dirname, "profiles.json");
const announcementsFile = path.join(__dirname, "announcements.json");

function readData(file, fallback = []) {
    try {
        if (fs.existsSync(file)) {
            return JSON.parse(fs.readFileSync(file, "utf8"));
        }
    } catch (error) {
        console.error("File read error:", path.basename(file), error.message);
    }
    return fallback;
}

function saveData(file, data) {
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

let attendance = readData(dataFile);
let history = readData(historyFile);
let profiles = readData(profilesFile);
let announcements = readData(announcementsFile);

function saveAttendance() {
    saveData(dataFile, attendance);
}

function saveHistory() {
    saveData(historyFile, history);
}

function saveProfiles() {
    saveData(profilesFile, profiles);
}

function saveAnnouncements() {
    saveData(announcementsFile, announcements);
}

function requireAdmin(req, res, next) {
    if (!req.session.isAdmin) {
        return res.status(401).json({ error: "Admin login required" });
    }
    next();
}

const allowedStatuses = ["WAY SIGNAL", "BUSY", "NAG LAAG"];

function findMember(name) {
    return attendance.find(
        person => person.name.toLowerCase() === name.toLowerCase()
    );
}

function recordHistory(name, status, action) {
    history.unshift({
        id: crypto.randomUUID(),
        name,
        status,
        action,
        time: new Date().toISOString()
    });

    if (history.length > 5000) history.length = 5000;
    saveHistory();
}

// PUBLIC ATTENDANCE

app.get("/api/attendance", (req, res) => {
    res.json(attendance);
});

app.post("/api/attendance", (req, res) => {
    const { name, status } = req.body;

    if (
        typeof name !== "string" ||
        !name.trim() ||
        name.trim().length > 30 ||
        !allowedStatuses.includes(status)
    ) {
        return res.status(400).json({ error: "Invalid name or status" });
    }

    const cleanName = name.trim();

    const record = {
        name: cleanName,
        status,
        time: new Date().toLocaleString()
    };

    const existing = attendance.findIndex(
        person => person.name.toLowerCase() === cleanName.toLowerCase()
    );

    if (existing !== -1) {
        attendance[existing] = record;
    } else {
        attendance.push(record);
    }

    saveAttendance();
    recordHistory(cleanName, status, "CHECK-IN");

    res.json({ success: true, message: "Attendance saved!" });
});

// DASHBOARD STATISTICS AND LEADERBOARD

app.get("/api/dashboard", (req, res) => {
    const stats = {
        totalMembers: attendance.length,
        waySignal: attendance.filter(p => p.status === "WAY SIGNAL").length,
        busy: attendance.filter(p => p.status === "BUSY").length,
        nagLaag: attendance.filter(p => p.status === "NAG LAAG").length,
        totalCheckins: history.length
    };

    const counts = {};

    history.forEach(item => {
        const key = item.name.toLowerCase();

        if (!counts[key]) {
            counts[key] = { name: item.name, checkins: 0 };
        }

        if (item.action === "CHECK-IN") {
            counts[key].checkins++;
        }
    });

    const leaderboard = Object.values(counts)
        .sort((a, b) => b.checkins - a.checkins)
        .slice(0, 20);

    res.json({ stats, leaderboard });
});

// ATTENDANCE HISTORY

app.get("/api/history", (req, res) => {
    res.json(history.slice(0, 200));
});

// MEMBER PROFILES

app.get("/api/profiles", (req, res) => {
    const result = attendance.map(member => {
        const profile = profiles.find(
            p => p.name.toLowerCase() === member.name.toLowerCase()
        ) || {};

        const checkins = history.filter(
            h => h.name.toLowerCase() === member.name.toLowerCase()
            && h.action === "CHECK-IN"
        ).length;

        return {
            name: member.name,
            status: member.status,
            time: member.time,
            bio: profile.bio || "",
            checkins
        };
    });

    res.json(result);
});

// ADMIN LOGIN

app.post("/api/admin/login", (req, res) => {
    const { username, password } = req.body;

    if (
        typeof username !== "string" ||
        typeof password !== "string" ||
        username !== process.env.ADMIN_USERNAME ||
        password !== process.env.ADMIN_PASSWORD
    ) {
        return res.status(401).json({
            error: "Incorrect username or password"
        });
    }

    req.session.isAdmin = true;
    res.json({ success: true, message: "Admin login successful!" });
});

app.get("/api/admin/session", (req, res) => {
    res.json({ loggedIn: !!req.session.isAdmin });
});

app.get("/api/admin/attendance", requireAdmin, (req, res) => {
    res.json(attendance);
});

app.post("/api/admin/logout", requireAdmin, (req, res) => {
    req.session.destroy(() => {
        res.json({ success: true });
    });
});

// EDIT ATTENDANCE

app.put("/api/admin/attendance/:name", requireAdmin, (req, res) => {
    const { status } = req.body;

    if (!allowedStatuses.includes(status)) {
        return res.status(400).json({ error: "Invalid status" });
    }

    const person = findMember(req.params.name);

    if (!person) {
        return res.status(404).json({ error: "Member not found" });
    }

    person.status = status;
    person.time = new Date().toLocaleString();

    saveAttendance();
    recordHistory(person.name, status, "STATUS EDITED");

    res.json({ success: true, message: "Status updated!" });
});

// DELETE ATTENDANCE

app.delete("/api/admin/attendance/:name", requireAdmin, (req, res) => {
    const index = attendance.findIndex(
        person => person.name.toLowerCase() === req.params.name.toLowerCase()
    );

    if (index === -1) {
        return res.status(404).json({ error: "Member not found" });
    }

    const removed = attendance.splice(index, 1)[0];

    saveAttendance();
    recordHistory(removed.name, removed.status, "MEMBER DELETED");

    res.json({ success: true, message: "Attendance deleted!" });
});

// UPDATE MEMBER PROFILE

app.put("/api/admin/profiles/:name", requireAdmin, (req, res) => {
    const member = findMember(req.params.name);

    if (!member) {
        return res.status(404).json({ error: "Member not found" });
    }

    const bio = typeof req.body.bio === "string"
        ? req.body.bio.trim().slice(0, 160)
        : "";

    let profile = profiles.find(
        p => p.name.toLowerCase() === member.name.toLowerCase()
    );

    if (!profile) {
        profile = { name: member.name, bio: "" };
        profiles.push(profile);
    }

    profile.bio = bio;
    saveProfiles();

    res.json({ success: true, profile });
});

// ANNOUNCEMENTS

app.get("/api/announcements", (req, res) => {
    res.json(announcements);
});

app.post("/api/admin/announcements", requireAdmin, (req, res) => {
    const message = req.body.message;

    if (
        typeof message !== "string" ||
        !message.trim() ||
        message.trim().length > 500
    ) {
        return res.status(400).json({
            error: "Announcement must be 1 to 500 characters"
        });
    }

    const announcement = {
        id: crypto.randomUUID(),
        message: message.trim(),
        time: new Date().toISOString()
    };

    announcements.unshift(announcement);
    saveAnnouncements();

    res.json({ success: true, announcement });
});

app.delete("/api/admin/announcements/:id", requireAdmin, (req, res) => {
    const index = announcements.findIndex(
        item => item.id === req.params.id
    );

    if (index === -1) {
        return res.status(404).json({ error: "Announcement not found" });
    }

    announcements.splice(index, 1);
    saveAnnouncements();

    res.json({ success: true });
});

// EXPORT ATTENDANCE AS CSV

app.get("/api/admin/export", requireAdmin, (req, res) => {
    function csv(value) {
        return '"' + String(value ?? "").replace(/"/g, '""') + '"';
    }

    const rows = [
        ["Name", "Status", "Last Updated"],
        ...attendance.map(p => [p.name, p.status, p.time])
    ];

    const output = rows.map(row => row.map(csv).join(",")).join("\n");

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
        "Content-Disposition",
        'attachment; filename="gc-attendance.csv"'
    );

    res.send("\uFEFF" + output);
});

app.listen(PORT, "0.0.0.0", () => {
    console.log(`GC Attendance running at http://localhost:${PORT}`);
});
