const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../google-apps-script.gs'), 'utf8');
const clientSource = fs.readFileSync(path.join(__dirname, '../survey.js'), 'utf8');
const id = '11111111-1111-4111-8111-111111111111';

async function frontend(responses = []) {
    const elements = new Map();
    const requests = [];
    const statuses = [];
    const answers = { overall: '4', favorite: 'Family time' };
    let focused;
    function element(name) {
        let text = name === 'submitSurvey' ? 'Submit feedback' : '';
        return {
            children: [], handlers: {}, disabled: false,
            hidden: ['surveyForm', 'confirmation', 'retryLoad'].includes(name),
            get textContent() { return text; },
            set textContent(value) {
                text = value;
                if (name === 'formStatus') statuses.push(value);
            },
            classList: { toggle() {} },
            append(...children) { this.children.push(...children); },
            appendChild(child) { this.children.push(child); },
            replaceChildren() { this.children = []; },
            setAttribute() {},
            addEventListener(event, handler) { this.handlers[event] = handler; },
            reportValidity: () => true,
            focus() { focused = name; }
        };
    }
    const getElement = name => {
        if (!elements.has(name)) elements.set(name, element(name));
        return elements.get(name);
    };
    const config = {
        success: true,
        sections: [{ title: 'The big picture', questions: [{ id: 'overall', label: 'Overall experience', required: true, allowNotApplicable: false }] }],
        comments: [{ id: 'favorite', label: 'Highlight', required: true }]
    };
    const context = vm.createContext({
        document: { getElementById: getElement, createElement: () => element() },
        FormData: class { get(name) { return answers[name]; } },
        crypto: { randomUUID: () => id },
        AbortController,
        setTimeout: (callback, delay) => setTimeout(callback, delay === 1000 ? 0 : delay),
        clearTimeout,
        fetch: async (url, options) => {
            if (options.method !== 'POST') return { ok: true, json: async () => config };
            requests.push(JSON.parse(options.body));
            const result = responses.shift() ?? { success: true, id };
            if (result instanceof Error) throw result;
            return { ok: true, json: async () => result };
        }
    });
    vm.runInContext(clientSource, context);
    await new Promise(setImmediate);
    return {
        element: getElement, requests, statuses, answers,
        get focused() { return focused; },
        submit: () => getElement('surveyForm').handlers.submit({ preventDefault() {} })
    };
}

test('submission status is at the bottom and a matching server acknowledgement shows a confirmation receipt', async () => {
    const html = fs.readFileSync(path.join(__dirname, '../survey.html'), 'utf8');
    const statusPosition = html.indexOf('<p id="formStatus"');
    const submitPosition = html.indexOf('<button id="submitSurvey"');
    assert.ok(statusPosition > html.indexOf('</fieldset>') && statusPosition < submitPosition);
    assert.ok(submitPosition < html.indexOf('</form>'));
    const app = await frontend();
    await app.submit();
    assert.equal(app.requests.length, 1);
    assert.equal(app.element('surveyForm').hidden, true);
    assert.equal(app.element('confirmation').hidden, false);
    assert.match(app.element('confirmationReceipt').textContent, /Submission confirmed.*feedback has been saved/);
    assert.equal(app.element('confirmationReceipt').textContent, 'Submission confirmed. Your feedback has been saved.');
    assert.equal(app.focused, 'confirmationHeading');
});

test('a transient network error retries the identical response once and confirms only after acknowledgement', async () => {
    const app = await frontend([new TypeError('Failed to fetch'), { success: true, id }]);
    await app.submit();
    assert.equal(app.requests.length, 2);
    assert.deepEqual(app.requests[0], app.requests[1]);
    assert.ok(app.statuses.some(message => message.includes('Retrying safely')));
    assert.equal(app.element('confirmation').hidden, false);
});

test('persistent network errors focus the bottom error, preserve answers, and allow a duplicate-safe manual retry', async () => {
    const app = await frontend([new TypeError('Failed to fetch'), new TypeError('Failed to fetch')]);
    await app.submit();
    assert.equal(app.requests.length, 2);
    assert.equal(app.element('confirmation').hidden, true);
    assert.equal(app.element('surveyForm').hidden, false);
    assert.equal(app.element('surveyFields').disabled, true);
    assert.equal(app.element('submitSurvey').textContent, 'Retry submission');
    assert.equal(app.element('submitSurvey').disabled, false);
    assert.match(app.element('formStatus').textContent, /could not confirm.*Failed to fetch/);
    assert.equal(app.focused, 'formStatus');
    await app.submit();
    assert.deepEqual(app.requests[2], app.requests[0]);
    assert.equal(app.element('confirmation').hidden, false);
});

test('server rejection is not retried automatically and unlocks answers for correction', async () => {
    const app = await frontend([{ success: false, error: 'Choose a valid rating.' }]);
    await app.submit();
    assert.equal(app.requests.length, 1);
    assert.equal(app.element('confirmation').hidden, true);
    assert.equal(app.element('surveyFields').disabled, false);
    assert.equal(app.element('submitSurvey').textContent, 'Submit feedback');
    assert.match(app.element('formStatus').textContent, /not submitted.*Choose a valid rating/);
    assert.equal(app.focused, 'formStatus');
    app.answers.favorite = 'Corrected answer';
    await app.submit();
    assert.equal(app.requests[1].survey.comments.favorite, 'Corrected answer');
    assert.equal(app.element('confirmation').hidden, false);
});

test('a mismatched acknowledgement never produces a success confirmation', async () => {
    const app = await frontend([{ success: true, id: 'different-response' }]);
    await app.submit();
    assert.equal(app.element('confirmation').hidden, true);
    assert.equal(app.element('surveyFields').disabled, true);
    assert.match(app.element('formStatus').textContent, /did not confirm this response/);
    assert.equal(app.focused, 'formStatus');
});

test('homepage feedback precedes the complete resort section instead of splitting it', () => {
    const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
    const feedbackStart = html.indexOf('<section class="fade-in" id="survey">');
    const feedbackEnd = html.indexOf('</section>', feedbackStart);
    const resortHeading = html.indexOf('<h2>See the Resort</h2>');
    const resortStart = html.lastIndexOf('<section', resortHeading);
    const resortEnd = html.indexOf('</section>', resortHeading);
    assert.ok(feedbackStart >= 0 && feedbackEnd > feedbackStart && feedbackEnd < resortStart);
    assert.match(html.slice(resortStart, resortEnd), /href="https:\/\/www\.iberostar\.com\/en\/hotels\/montego-bay\/"/);
});

function backend() {
    let rows;
    let writeError = false;
    let released = 0;
    const errors = [];
    const sheet = {
        getLastRow: () => rows.length,
        getLastColumn: () => Math.max(...rows.map(row => row.length)),
        getRange(row, column, count = 1, columns = 1) {
            return {
                getValues: () => rows.slice(row - 1, row - 1 + count).map(values => values.slice(column - 1, column - 1 + columns)),
                getDisplayValues() { return this.getValues().map(values => values.map(String)); },
                setValues(values) {
                    values.forEach((valuesRow, index) => {
                        rows[row - 1 + index] ??= [];
                        valuesRow.forEach((value, offset) => { rows[row - 1 + index][column - 1 + offset] = value; });
                    });
                    return this;
                },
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
                comments: Object.fromEntries(config.comments.map(question => [question.id, 'N/A']))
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

test('saves all required 1-5 ratings, N/A values, and safe multiline comments in header order', () => {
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
    questions.forEach(question => {
        const column = app.rows[0].indexOf(question.label);
        const rating = survey.ratings[question.id];
        assert.ok(column >= 2);
        assert.equal(row[column], rating === 'N/A' ? rating : Number(rating));
    });
    app.config.comments.forEach(question => {
        const column = app.rows[0].indexOf(question.label);
        const text = survey.comments[question.id].trim();
        assert.equal(row[column], /^[=+\-@]/.test(text) ? "'" + text : text);
    });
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
    for (const value of ['', '6', 'excellent', {}, 4, undefined]) {
        const survey = app.survey();
        survey.ratings.hotel = value;
        invalid.push(survey);
    }
    for (const value of ['', '   \n ', 'x'.repeat(1501), 'text\u0000', 123, null, undefined]) {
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

test('every answer is required, with N/A rejected throughout The big picture and accepted elsewhere', () => {
    const app = backend();
    const bigPictureIds = ['overall', 'planning', 'communication', 'mission', 'connections'];
    for (const question of app.config.sections.flatMap(section => section.questions)) {
        const survey = app.survey();
        survey.ratings[question.id] = '';
        assert.equal(app.post(survey).success, false, question.id);
        assert.equal(app.rows.length, 1);
        survey.ratings[question.id] = 'N/A';
        assert.equal(app.post(survey).success, !bigPictureIds.includes(question.id), question.id);
        if (app.rows.length > 1) app.rows.pop();
    }
    for (const question of app.config.comments) {
        const survey = app.survey();
        survey.comments[question.id] = '  \n ';
        assert.equal(app.post(survey).success, false, question.id);
        assert.equal(app.rows.length, 1);
    }
});

test('updated question headers preserve historical answers and N/A values in their original columns', () => {
    const app = backend();
    const expectedHeaders = [...app.rows[0]];
    const changes = [
        ['Bus transportation to and from Kellits and beach day', 'Bus transportation to and from Kellits'],
        ['How was the balance between planned activities and free time?', 'Was there a balance between planned activities and free time?'],
        ['What else would you like us to know about the hotel and food?', 'What else would you like us to know about the hotel and food? Please share details about room conditions, mold, cleanliness, hygiene, or anything else you would like the organizers to hear.']
    ];
    changes.forEach(([current, previous]) => { app.rows[0][app.rows[0].indexOf(current)] = previous; });
    const historical = [id, '2026-12-01', ...Array(app.rows[0].length - 2).fill('N/A')];
    app.rows.push([...historical]);
    for (const balanceLabel of ['Was there a balance between planned activities and free time?', 'Balance of planned activities and free time']) {
        app.rows[0][16] = balanceLabel;
        app.get('surveyConfig');
        assert.deepEqual(app.rows[0], expectedHeaders);
        assert.deepEqual(app.rows[1], historical);
        assert.equal(app.rows.length, 2);
    }
});

test('new mission, connections, and hotel/food answers append without shifting historical columns', () => {
    const app = backend();
    const originalHeaders = app.rows[0].slice(0, 20);
    app.rows[0].splice(20);
    const historical = [id, '2026-12-01', ...Array(15).fill(4), 'Family time', 'More shade', 'Another reunion'];
    app.rows.push([...historical]);
    app.get('surveyConfig');
    assert.deepEqual(app.rows[0].slice(0, 20), originalHeaders);
    assert.deepEqual(app.rows[1], historical);
    assert.equal(app.rows[0].length, 23);

    const survey = app.survey();
    survey.id = '22222222-2222-4222-8222-222222222222';
    survey.ratings.mission = '4';
    survey.ratings.connections = '5';
    survey.comments.hotelFood = 'Please address mold and hygiene conditions in the rooms.';
    assert.equal(app.post(survey).success, true);
    assert.deepEqual(Array.from(app.rows[2].slice(20)), [4, 5, survey.comments.hotelFood]);
    assert.equal(app.rows[2][17], 'N/A');
    assert.equal(app.rows[2][18], 'N/A');
    assert.equal(app.rows[2][19], 'N/A');
    assert.equal(app.config.comments.find(question => question.id === 'hotelFood').section, 'Hotel accommodations and hotel food');
    assert.deepEqual(app.rows[1], historical);
});

test('submission retries never duplicate or overwrite a saved response', () => {
    const app = backend();
    const survey = app.survey();
    assert.equal(app.post(survey).success, true);
    assert.equal(app.post(survey).success, true);
    survey.comments.favorite = 'Changed after submission';
    assert.equal(app.post(survey).success, true);
    assert.equal(app.rows.length, 2);
    assert.equal(app.rows[1][17], 'N/A');
});

test('storage failures are reported without success and release the submission lock', () => {
    const app = backend();
    app.failWrites();
    assert.deepEqual(app.post(app.survey()), { success: false, error: 'Spreadsheet unavailable' });
    assert.equal(app.rows.length, 1);
    assert.deepEqual(app.errors, ['Spreadsheet unavailable']);
    assert.equal(app.released, 1);
});
