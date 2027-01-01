import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolate state writes in a temp directory so production data/exam_calendar_state.json stays untouched
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'govcareer-exam-test-'));
process.env.EXAM_STATE_DIR = tmpDir;
// Force deterministic extraction in test mode (no external LLM calls)
delete process.env.GEMINI_API_KEY;

const PLACEHOLDER_RE = /verify on|check official|see official portal|annual — check/i;

async function run() {
  try {
    const engine = await import('../server/examCalendarEngine.ts');

    // 1. Verify zero generic placeholder labels in live exams and ExamEvent projections
    const liveExams = engine.getLiveExaminations();
    assert.ok(liveExams.length >= 6, `Expected at least 6 live 2027 exams, got ${liveExams.length}`);

    for (const exam of liveExams) {
      assert.doesNotMatch(exam.examDatesText, PLACEHOLDER_RE, `Placeholder in examDatesText for ${exam.id}`);
      assert.doesNotMatch(
        exam.applicationWindowText,
        PLACEHOLDER_RE,
        `Placeholder in applicationWindowText for ${exam.id}`
      );
      assert.doesNotMatch(exam.instructions, PLACEHOLDER_RE, `Placeholder in instructions for ${exam.id}`);
      assert.doesNotMatch(exam.admitCardDate, PLACEHOLDER_RE, `Placeholder in admitCardDate for ${exam.id}`);
      assert.doesNotMatch(exam.resultDate, PLACEHOLDER_RE, `Placeholder in resultDate for ${exam.id}`);
    }

    const events = engine.getLiveExamsAsExamEvents();
    assert.ok(events.length >= 6, `Expected >=6 ExamEvent projections, got ${events.length}`);
    for (const ev of events) {
      assert.doesNotMatch(ev.eventDate, PLACEHOLDER_RE, `Placeholder in eventDate for ${ev.id}`);
      assert.doesNotMatch(ev.instructions || '', PLACEHOLDER_RE, `Placeholder in event instructions for ${ev.id}`);
    }

    // 2. Verify independently confirmed 2027 exam baseline facts
    const gate = liveExams.find((e) => e.id.includes('gate'));
    assert.ok(gate, 'GATE 2027 record missing');
    assert.equal(gate.examStartDate, '2027-02-06', 'GATE 2027 start date mismatch');
    assert.match(gate.resultDate, /19 March 2027/i, 'GATE 2027 result date mismatch');

    const cuetPg = liveExams.find((e) => e.id.includes('cuet-pg'));
    assert.ok(cuetPg, 'CUET-PG 2027 record missing');
    const cuetPgOnJan1 = engine.computeLiveExamFields(cuetPg, '2027-01-01');
    assert.equal(cuetPgOnJan1.scheduleStatus, 'APPLICATION OPEN', 'CUET-PG 2027 must be APPLICATION OPEN on 2027-01-01');

    const cuetUg = liveExams.find((e) => e.id.includes('cuet-ug'));
    assert.ok(cuetUg, 'CUET-UG 2027 record missing');
    assert.equal(cuetUg.scheduleStatus, 'TENTATIVE', 'CUET-UG 2027 must be marked TENTATIVE');

    const upsc = liveExams.find((e) => e.id.includes('upsc'));
    assert.ok(upsc, 'UPSC CSE 2027 record missing');
    assert.equal(upsc.examStartDate, '2027-05-23', 'UPSC CSE Prelims 2027 date mismatch');

    const ssc = liveExams.find((e) => e.id.includes('ssc-cgl'));
    assert.ok(ssc, 'SSC CGL 2027 record missing');
    assert.equal(ssc.scheduleStatus, 'NOT YET ANNOUNCED', 'SSC CGL 2027 must be NOT YET ANNOUNCED');

    // 3. Notice extraction MUST stage as pending_review (never auto-confirm live exam dates)
    const sampleNotice =
      'Corrigendum Notice: SSC CGL 2027 official notification date is 15 March 2027. ' +
      'Application window opens on 15 March 2027 and closes on 14 April 2027. ' +
      'Tier-I examination scheduled tentatively from 20 June 2027.';
    const analysis1 = await engine.analyzeOfficialNotice({
      noticeText: sampleNotice,
      sourceUrl: 'https://ssc.gov.in/corrigendum-cgl-2027',
      targetExamId: ssc.id,
    });
    assert.equal(analysis1.duplicate, false, 'First notice analysis should not be duplicate');
    assert.ok(analysis1.detection, 'Expected detection record');
    assert.equal(analysis1.detection.status, 'pending_review', 'Extracted notice must stay pending_review');

    const sscBeforeApproval = engine.getLiveExaminations().find((e) => e.id === ssc.id);
    assert.equal(
      sscBeforeApproval?.scheduleStatus,
      'NOT YET ANNOUNCED',
      'Live exam must NOT be auto-confirmed before admin review'
    );

    // 4. Duplicate detection skips identical document hashes
    const analysisDup = await engine.analyzeOfficialNotice({
      noticeText: sampleNotice,
      sourceUrl: 'https://ssc.gov.in/corrigendum-cgl-2027',
      targetExamId: ssc.id,
    });
    assert.equal(analysisDup.duplicate, true, 'Identical notice must be flagged as duplicate');

    // 5. Admin update records dateHistory, sets scheduleRevised, and enqueues deduplicated notification
    const updateRes = await engine.applyExamAdminUpdate({
      examId: gate.id,
      actorEmail: 'dheerajchukka886@gmail.com',
      sourceUrl: 'https://gate2027.iitm.ac.in/corrigendum',
      reason: 'Unit test revision check',
      patch: {
        examDatesText: '6, 7, 13, 14, 20, 21 and 27 February 2027',
        examEndDate: '2027-02-27',
        revisionNote: 'Additional session added for revised schedule test.',
      },
    });
    assert.ok(updateRes.revisionsCount >= 1, 'Expected at least 1 changed field');
    assert.equal(updateRes.exam.scheduleRevised, true, 'Schedule revision must set scheduleRevised=true');
    assert.ok(updateRes.exam.dateHistory.length >= 1, 'dateHistory must preserve previous value');

    const snap = engine.getMonitorSnapshot();
    assert.ok(snap.duplicatesSkipped >= 1, 'duplicatesSkipped metric should increment');
    assert.ok(snap.notificationsQueued >= 1, 'Schedule revision must enqueue a notification');
    assert.ok(snap.notificationQueue.length >= 1, 'Notification queue log must contain entry');

    // Repeating same revision with identical reason/values should not duplicate history count on no-op
    const noOp = await engine.applyExamAdminUpdate({
      examId: gate.id,
      actorEmail: 'dheerajchukka886@gmail.com',
      sourceUrl: 'https://gate2027.iitm.ac.in/corrigendum',
      reason: 'No-op check',
      patch: {
        examDatesText: '6, 7, 13, 14, 20, 21 and 27 February 2027',
        examEndDate: '2027-02-27',
      },
    });
    assert.equal(noOp.revisionsCount, 0, 'Unchanged patch should record zero changed fields');

    console.log('ALL EXAM CALENDAR TESTS PASSED:', {
      examsChecked: liveExams.length,
      eventsChecked: events.length,
      pendingDetections: snap.pendingVerification,
      duplicatesSkipped: snap.duplicatesSkipped,
      notificationsQueued: snap.notificationsQueued,
      gateHistoryEntries: updateRes.exam.dateHistory.length,
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('EXAM CALENDAR TEST FAILED:', err);
  process.exit(1);
});
