/* Events page. Events come from /api/events and are split into upcoming and past
   by comparing each date with today, so the page stays correct as dates pass. */

(() => {
  const list = document.getElementById('event-list');
  const status = document.getElementById('event-status');
  const heading = document.getElementById('events-heading');
  const viewButtons = document.querySelectorAll('.event-views button');
  const categorySelect = document.getElementById('event-category');
  const calendarStatus = document.getElementById('calendar-status');
  const feedInput = document.getElementById('calendar-feed-url');
  const copyButton = document.getElementById('copy-calendar-link');
  const subscribeLink = document.getElementById('subscribe-calendar');

  let events = [];
  let view = 'upcoming';

  function parseDate(isoDate) {
    const [year, month, day] = isoDate.split('-').map(Number);
    return new Date(year, month - 1, day);
  }

  function eventsFor(whichView) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return whichView === 'upcoming'
      ? events.filter(event => parseDate(event.event_date) >= today)
          .sort((a, b) => parseDate(a.event_date) - parseDate(b.event_date))
      : events.filter(event => parseDate(event.event_date) < today)
          .sort((a, b) => parseDate(b.event_date) - parseDate(a.event_date));
  }

  // Reads the start and end of an event from the free text typed in the admin.
  // Understands "6:30 pm to 9:00 pm", "6:30 - 9:00 pm" (am/pm written once), "18:30 - 20:00",
  // "6.30pm", "5pm", "noon" and "a.m."/"p.m.". A bare number such as "2nd" is not a time.
  // Returns { start, end } in minutes after midnight (end may be null), or null for no time.
  // The same reader is in supabase/functions/feeds/index.ts for the calendar feed.
  function readTimes(value) {
    const text = String(value || '').toLowerCase()
      .replace(/\bnoon\b/g, '12:00 pm')
      .replace(/\bmidnight\b/g, '12:00 am')
      .replace(/(\d)\.(\d{2})/g, '$1:$2')
      .replace(/\b([ap])\.?\s?m\b\.?/g, '$1m');
    const tokens = [];
    for (const match of text.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/g)) {
      const hour = Number(match[1]);
      const minute = match[2] === undefined ? 0 : Number(match[2]);
      const meridiem = match[3] || '';
      if (match[2] === undefined && !meridiem) continue;
      if (minute > 59 || hour > 23 || (meridiem && (hour < 1 || hour > 12))) continue;
      tokens.push({ hour, minute, meridiem });
      if (tokens.length === 2) break;
    }
    if (tokens.length === 0) return null;
    const minutes = (hour, minute, meridiem) => (meridiem ? (hour % 12) + (meridiem === 'pm' ? 12 : 0) : hour) * 60 + minute;
    const [first, second] = tokens;
    if (!second) return { start: minutes(first.hour, first.minute, first.meridiem), end: null };
    const end = minutes(second.hour, second.minute, second.meridiem);
    let start;
    if (first.meridiem || !second.meridiem || first.hour > 12) {
      start = minutes(first.hour, first.minute, first.meridiem);
    } else {
      // "6:30 - 9:00 pm": the start takes the end's am/pm, unless that puts it after the end ("11:00 - 1:00 pm").
      start = minutes(first.hour, first.minute, second.meridiem);
      if (start > end) start = minutes(first.hour, first.minute, second.meridiem === 'pm' ? 'am' : 'pm');
    }
    return { start, end };
  }

  // Start and end for a calendar entry. Ghana keeps GMT all year, so church times are UTC.
  // An event with no readable time becomes an all-day entry; one with only a start lasts an hour.
  function calendarTimes(event) {
    const [year, month, day] = event.event_date.split('-').map(Number);
    const start = new Date(Date.UTC(year, month - 1, day));
    const times = readTimes(event.event_time);
    if (!times) {
      const end = new Date(start);
      end.setUTCDate(end.getUTCDate() + 1);
      return { start, end, allDay: true };
    }
    const end = new Date(start);
    start.setUTCMinutes(times.start);
    if (times.end === null) {
      end.setTime(start.getTime() + 60 * 60 * 1000);
    } else {
      end.setUTCMinutes(times.end);
      if (end <= start) end.setUTCDate(end.getUTCDate() + 1);
    }
    return { start, end, allDay: false };
  }

  function googleCalendarUrl(event) {
    const { start, end, allDay } = calendarTimes(event);
    const pad = number => String(number).padStart(2, '0');
    const day = date => `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`;
    const dayAndTime = date => `${day(date)}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}00Z`;
    const format = allDay ? day : dayAndTime;
    return `https://calendar.google.com/calendar/render?${new URLSearchParams({
      action: 'TEMPLATE',
      text: event.title,
      dates: `${format(start)}/${format(end)}`,
      details: event.description || '',
      location: event.location || ''
    })}`;
  }

  function eventItem(event) {
    const item = document.createElement('li');
    item.className = 'event';
    item.id = `event-${event.id}`;

    const date = document.createElement('p');
    date.className = 'event-date';
    date.textContent = window.rtwc.formatDate(event.event_date);

    const title = document.createElement('h3');
    title.textContent = event.title;

    const details = document.createElement('p');
    details.className = 'event-meta';
    details.textContent = [
      event.event_time ? window.rtwc.formatTime(event.event_time) : 'Time to be announced',
      event.location || 'Venue to be announced',
      event.category
    ].join(', ');

    item.append(date, title, details);

    if (event.description) {
      const description = document.createElement('p');
      description.textContent = event.description;
      item.append(description);
    }

    if (view === 'upcoming') {
      // Google Calendar opens in a new tab; the .ics file opens Apple Calendar (on an
      // iPhone it offers "Add to Calendar") or Outlook.
      const links = document.createElement('p');
      links.className = 'event-calendar-links';
      const calendarLink = (text, href, extra) => {
        const link = document.createElement('a');
        link.href = href;
        link.textContent = text;
        Object.entries(extra).forEach(([name, value]) => link.setAttribute(name, value));
        const label = document.createElement('span');
        label.className = 'visually-hidden';
        label.textContent = `: ${event.title}`;
        link.append(label);
        return link;
      };
      links.append(
        calendarLink('Add to Google Calendar', googleCalendarUrl(event), { target: '_blank', rel: 'noopener' }),
        calendarLink('Apple or Outlook (.ics)', window.rtwcData.eventCalendarUrl(event.id), { download: '' })
      );
      item.append(links);
    }
    return item;
  }

  function showEvents() {
    const inView = eventsFor(view);
    const matches = categorySelect.value === 'all'
      ? inView
      : inView.filter(event => event.category === categorySelect.value);

    heading.textContent = view === 'upcoming' ? 'Upcoming Events' : 'Past Events';
    list.replaceChildren(...matches.map(eventItem));

    if (matches.length > 0) status.textContent = '';
    else if (categorySelect.value !== 'all') status.textContent = 'No events of this type. Choose "All events" to see the rest.';
    else if (view === 'upcoming') status.textContent = 'No upcoming events right now. Please check back soon.';
    else status.textContent = 'No past events to show yet.';

    document.getElementById('count-upcoming').textContent = eventsFor('upcoming').length;
    document.getElementById('count-past').textContent = eventsFor('past').length;
  }

  viewButtons.forEach(button => {
    button.addEventListener('click', () => {
      view = button.dataset.view;
      viewButtons.forEach(other => other.setAttribute('aria-pressed', String(other === button)));
      showEvents();
    });
  });

  categorySelect.addEventListener('change', showEvents);

  // The feed is served by Supabase (the "feeds" Edge Function), so the link works
  // wherever this page is opened.
  const feedUrl = window.rtwcData.calendarUrl;
  feedInput.value = feedUrl;
  subscribeLink.href = feedUrl.replace(/^https?:/, 'webcal:');

  copyButton.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(feedInput.value);
      calendarStatus.textContent = 'Link copied. Paste it into the "Subscribe by URL" or "From URL" box in your calendar app.';
    } catch (error) {
      console.error('Could not copy the calendar link.', error);
      feedInput.select();
      calendarStatus.textContent = 'The link could not be copied for you. It is selected above, so you can copy it yourself.';
    }
  });

  (async () => {
    try {
      const data = await window.rtwc.getJSON('/api/events');
      if (!Array.isArray(data)) throw new Error('/api/events returned an invalid response.');
      events = data;
      showEvents();
    } catch (error) {
      console.error('Could not load events.', error);
      status.textContent = 'Events could not be loaded. Please try again later.';
    }
  })();
})();
