const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../google-apps-script.gs'), 'utf8');
const id = '11111111-1111-4111-8111-111111111111';

function backend() {
    let rows;
    let writeError = false;
    let released = 0;
    const errors = [];
    const sheet = {
        getLastRow: () => rows.length,
        getRange(row, column, count = 1, columns = 1) {
            return {
                getValues: () => rows.slice(row - 1, row - 1 + count).map(values => values.slice(column - 1, column - 1 + columns)),
                getDisplayValues() { return this.getValues().map(values => values.map(String)); },
                setValues(values) { rows.splice(row - 1, values.length, ...values); return this; },
                setBackground() { return this; },
                setFontColor() { return this; },
                setFontWeight() { return this; }
            };
        },
        appendRow(values) {
            if (writeError) throw new Error('Spreadsheet unavailable');
            rows.push(values);
        },
        setFrozenRows() {}
    };
    const context = vm.createContext({
        SpreadsheetApp: { openById: () => ({
            getSheetByName: name => name === 'Reunion Survey' && rows ? sheet : null,
            insertSheet: name => {
                assert.equal(name, 'Reunion Survey');
                rows = [];
                return sheet;
            }
        }) },
        LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() { released += 1; } }) },
        ContentService: {
            MimeType: { JSON: 'application/json' },
            createTextOutput: text => ({ text, setMimeType() { return this; } })
        },
        console: { error: error => errors.push(error.message) }
    });
    vm.runInContext(source, context);
    const config = JSON.parse(context.doGet({ parameter: { action: 'surveyConfig' } }).text);
    return {
        config, context, errors,
        get rows() { return rows; },
        get released() { return released; },
        failWrites() { writeError = true; },
        get(action) { return JSON.parse(context.doGet({ parameter: { action } }).text); },
        post(survey) {
            return JSON.parse(context.doPost({ parameter: {}, postData: { contents: JSON.stringify({ action: 'submitSurvey', survey }) } }).text);
        },
        survey() {
            return {
                id,
                ratings: Object.fromEntries(config.sections.flatMap(section => section.questions).map(question => [question.id, question.required ? '5' : ''])),
                comments: Object.fromEntries(config.comments.map(question => [question.id, '']))
            };
        }
    };
}

test('anonymous config initializes its own tab and does not expose saved responses', () => {
    const app = backend();
    assert.equal(app.config.success, true);
    assert.equal(app.rows.length, 1);
    const survey = app.survey();
    survey.comments.favorite = 'Private feedback';
    assert.equal(app.post(survey).success, true);
    assert.deepEqual(app.get('surveyConfig'), app.config);
    assert.equal(app.rows.length, 2);
    assert.ok(!JSON.stringify(app.get('surveyConfig')).includes('Private feedback'));
    assert.equal(app.get('listSurveys').success, false);
});

test('saves 1-5 ratings, distinct blank and N/A values, and safe multiline comments in header order', () => {
    const app = backend();
    const survey = app.survey();
    ['planning', 'hotel', 'food', 'safety', 'website'].forEach((key, index) => {
        survey.ratings[key] = String(index + 1);
    });
    survey.ratings.kellitsBus = 'N/A';
    survey.comments.favorite = '  =SUM(A1:A2)\nSecond line  ';
    survey.comments.improve = '+More shade';
    survey.comments.future = 'x'.repeat(1500);
    assert.deepEqual(app.post(survey), { success: true, id });
    const row = app.rows[1];
    assert.equal(row.length, app.rows[0].length);
    assert.equal(row[0], id);
    assert.ok(Number.isFinite(Date.parse(row[1])));
    const questions = app.config.sections.flatMap(section => section.questions);
    questions.forEach((question, index) => {
        assert.equal(app.rows[0][index + 2], question.label);
        const rating = survey.ratings[question.id];
        assert.equal(row[index + 2], rating === '' || rating === 'N/A' ? rating : Number(rating));
    });
    assert.deepEqual(Array.from(row.slice(-3)), ["'=SUM(A1:A2)\nSecond line", "'+More shade", 'x'.repeat(1500)]);
    assert.equal(app.released, 1);
});

test('invalid input cannot save and reports a useful error', () => {
    const app = backend();
    const invalid = [
        null, [], {}, { ...app.survey(), id: 'invalid' },
        { ...app.survey(), ratings: null }, { ...app.survey(), comments: [] }
    ];
    for (const value of ['', 'N/A', '0', '6', '1.5', 5, null, undefined]) {
        const survey = app.survey();
        survey.ratings.overall = value;
        invalid.push(survey);
    }
    for (const value of ['6', 'excellent', {}, 4, undefined]) {
        const survey = app.survey();
        survey.ratings.hotel = value;
        invalid.push(survey);
    }
    for (const value of ['x'.repeat(1501), 'text\u0000', 123, null, undefined]) {
        const survey = app.survey();
        survey.comments.favorite = value;
        invalid.push(survey);
    }
    invalid.forEach(survey => {
        const result = app.post(survey);
        assert.equal(result.success, false, JSON.stringify(survey));
        assert.ok(result.error);
        assert.equal(app.rows.length, 1);
    });
    assert.equal(app.errors.length, invalid.length);
    assert.equal(app.released, invalid.length);
});

test('submission retries never duplicate or overwrite a saved response', () => {
    const app = backend();
    const survey = app.survey();
    assert.equal(app.post(survey).success, true);
    assert.equal(app.post(survey).success, true);
    survey.comments.favorite = 'Changed after submission';
    assert.equal(app.post(survey).success, true);
    assert.equal(app.rows.length, 2);
    assert.equal(app.rows[1].at(-3), '');
});

test('storage failures are reported without success and release the submission lock', () => {
    const app = backend();
    app.failWrites();
    assert.deepEqual(app.post(app.survey()), { success: false, error: 'Spreadsheet unavailable' });
    assert.equal(app.rows.length, 1);
    assert.deepEqual(app.errors, ['Spreadsheet unavailable']);
    assert.equal(app.released, 1);
});
