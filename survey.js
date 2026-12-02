(() => {
    'use strict';

    const endpoint = 'https://script.google.com/macros/s/AKfycbyP_WliVMHQDVhYX1HX7oHkEYcRZcQKt3pfebS6VG9-x7dibMN4OVw1cfw6XLqSRPeA/exec';
    const form = document.getElementById('surveyForm');
    const fields = document.getElementById('surveyFields');
    const loadStatus = document.getElementById('loadStatus');
    const status = document.getElementById('formStatus');
    const submit = document.getElementById('submitSurvey');
    const retry = document.getElementById('retryLoad');
    const ratingLabels = { '1': 'Poor', '2': 'Fair', '3': 'Good', '4': 'Very good', '5': 'Excellent', 'N/A': 'Not applicable / did not attend' };
    let config;
    let pendingSurvey;
    let busy = false;

    function setStatus(message, error = false, target = status) {
        target.textContent = message;
        target.classList.toggle('error', error);
    }

    async function request(action, data) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 30000);
        try {
            const response = await fetch(data ? endpoint : `${endpoint}?action=${action}&refresh=${Date.now()}`, {
                ...(data ? {
                    method: 'POST',
                    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                    body: JSON.stringify({ action, ...data })
                } : { cache: 'no-store' }),
                signal: controller.signal
            });
            if (!response.ok) throw new Error(`The survey service returned an error (${response.status}).`);
            const result = await response.json();
            if (!result.success) {
                throw Object.assign(new Error(result.error || 'The survey service could not complete the request.'), { serverRejected: true });
            }
            return result;
        } finally {
            clearTimeout(timer);
        }
    }

    function renderSurvey() {
        const questions = document.getElementById('surveyQuestions');
        questions.replaceChildren();
        config.sections.forEach(section => {
            const card = document.createElement('section');
            card.className = 'card';
            const heading = document.createElement('h2');
            heading.textContent = section.title;
            card.appendChild(heading);
            section.questions.forEach(question => {
                const group = document.createElement('fieldset');
                group.className = 'question';
                const legend = document.createElement('legend');
                legend.textContent = question.label;
                const options = document.createElement('div');
                options.className = 'options';
                Object.entries(ratingLabels).forEach(([value, description]) => {
                    if (question.allowNotApplicable === false && value === 'N/A') return;
                    const optionDescription = value === 'N/A' ? section.notApplicableDescription || description : description;
                    const label = document.createElement('label');
                    label.className = 'rating';
                    const input = document.createElement('input');
                    input.type = 'radio';
                    input.name = question.id;
                    input.value = value;
                    input.required = Boolean(question.required);
                    input.setAttribute('aria-label', `${value} - ${optionDescription}`);
                    const number = document.createElement('span');
                    number.textContent = value;
                    const caption = document.createElement('span');
                    caption.className = 'rating-description';
                    caption.textContent = optionDescription;
                    label.append(input, number, caption);
                    options.appendChild(label);
                });
                group.append(legend, options);
                card.appendChild(group);
            });
            config.comments.filter(question => question.section === section.title).forEach(question => appendComment(card, question));
            questions.appendChild(card);
        });
        const comments = document.getElementById('surveyComments');
        comments.replaceChildren();
        config.comments.filter(question => !question.section).forEach(question => appendComment(comments, question));
    }

    function appendComment(target, question) {
        const label = document.createElement('label');
        label.className = 'comment-label';
        label.htmlFor = question.id;
        label.textContent = question.label;
        const input = document.createElement('textarea');
        input.id = question.id;
        input.name = question.id;
        input.rows = 3;
        input.maxLength = 1500;
        input.required = Boolean(question.required);
        input.addEventListener('input', () => {
            input.setCustomValidity(input.value.trim() ? '' : 'Enter a response, or N/A if you have nothing to add.');
        });
        target.append(label, input);
    }

    async function loadSurvey() {
        retry.hidden = true;
        loadStatus.hidden = false;
        setStatus('Loading the survey...', false, loadStatus);
        try {
            config = await request('surveyConfig');
            renderSurvey();
            form.hidden = false;
            loadStatus.hidden = true;
        } catch (error) {
            setStatus(`Could not load the survey. ${error.name === 'AbortError' ? 'The request timed out.' : error.message} Please retry. If this continues, ask the organizer to check the survey backend deployment.`, true, loadStatus);
            retry.hidden = false;
        }
    }

    async function saveFeedback(survey) {
        try {
            return await request('submitSurvey', { survey });
        } catch (error) {
            if (error.name !== 'TypeError' && error.name !== 'AbortError') throw error;
            setStatus('The connection was interrupted. Retrying safely...');
            await new Promise(resolve => setTimeout(resolve, 1000));
            return request('submitSurvey', { survey });
        }
    }

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (busy) return;
        if (!pendingSurvey) {
            if (!form.reportValidity()) return;
            const data = new FormData(form);
            pendingSurvey = {
                id: crypto.randomUUID(),
                ratings: Object.fromEntries(config.sections.flatMap(section => section.questions).map(question => [question.id, data.get(question.id) || ''])),
                comments: Object.fromEntries(config.comments.map(question => [question.id, data.get(question.id).trim()]))
            };
        }
        busy = true;
        fields.disabled = true;
        submit.disabled = true;
        setStatus('Saving your feedback...');
        try {
            const result = await saveFeedback(pendingSurvey);
            if (result.id !== pendingSurvey.id) throw new Error('The service did not confirm this response.');
            form.hidden = true;
            document.getElementById('confirmation').hidden = false;
            document.getElementById('confirmationReceipt').textContent = `Submission confirmed. Your feedback has been saved. Reference: ${result.id}`;
            document.getElementById('confirmationHeading').focus();
            setStatus('');
        } catch (error) {
            if (error.serverRejected) {
                pendingSurvey = undefined;
                fields.disabled = false;
                submit.textContent = 'Submit feedback';
                setStatus(`Your feedback was not submitted. ${error.message} Review your answers and submit again.`, true);
            } else {
                setStatus(`We could not confirm your feedback was saved. ${error.name === 'AbortError' ? 'The request timed out.' : error.message} Your answers are kept on this page and locked for a safe retry. Check your connection, then use Retry submission without refreshing or closing this page; it will not create a duplicate response.`, true);
                submit.textContent = 'Retry submission';
            }
            status.focus();
        } finally {
            busy = false;
            submit.disabled = false;
        }
    });

    retry.addEventListener('click', loadSurvey);
    loadSurvey();
})();
