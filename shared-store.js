(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SalonBridgeStore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const KEYS = {
    SALONS: 'salonbridge_salons_v2',
    CUSTOMERS: 'salonbridge_customers_v2',
    BOOKINGS: 'salonbridge_bookings_v2',
    AUDIT: 'salonbridge_audit_logs_v2',
    ACTIVE_SALON: 'salonbridge_active_salon_slug',
    ACTIVE_CUSTOMER: 'salonbridge_active_customer_email',
    ADMIN_SESSION: 'salonbridge_admin_session_v2',
    CHANNEL: 'salonbridge_sync_v2',
    LAST_EVENT: 'salonbridge_last_sync_event',
  };

  const LEGACY_DEMO_SLUGS = new Set([
    'glow-studio-indiranagar',
    'curl-dye-koramangala',
    'the-groom-room-hsr',
    'my-salon',
    'dev-demo-salon',
    'aura-luxe',
    'aura-luxe-salon',
    'demo-salon',
  ]);

  const memoryStorage = {};
  function getStorage() {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage;
      }
    } catch (_) {}
    return {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(memoryStorage, k) ? memoryStorage[k] : null),
      setItem: (k, v) => {
        memoryStorage[k] = String(v);
      },
      removeItem: (k) => {
        delete memoryStorage[k];
      },
    };
  }

  let broadcastChannel = null;
  function getBroadcastChannel() {
    if (broadcastChannel) return broadcastChannel;
    try {
      if (typeof BroadcastChannel !== 'undefined' && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        broadcastChannel = new BroadcastChannel(KEYS.CHANNEL);
      }
    } catch (_) {}
    return broadcastChannel;
  }

  function safeJsonParse(raw, fallback) {
    if (!raw) return fallback;
    try {
      return JSON.parse(raw);
    } catch (_) {
      return fallback;
    }
  }

  function hashCredential(secret) {
    const str = String(secret || '');
    // Deterministic 64-bit FNV-1a mix for client credential verification (never plaintext)
    let h1 = 0x811c9dc5;
    let h2 = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= (c + i * 31) & 0xff;
      h2 = Math.imul(h2, 0x01000193);
    }
    return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }

  function slugify(text) {
    return String(text || '')
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64);
  }

  function isLegacyDemoSalon(salon) {
    if (!salon) return true;
    const slug = String(salon.slug || salon.id || '').toLowerCase();
    const name = String(salon.name || '').trim().toLowerCase();
    const email = String(salon.email || '').trim().toLowerCase();
    return (
      Boolean(salon.isDemo) ||
      LEGACY_DEMO_SLUGS.has(slug) ||
      name === 'my salon' ||
      email === 'demo@salon.com' ||
      email === 'demo@salonbridge.com' ||
      email === 'owner@salonbridge.com' ||
      !name
    );
  }

  function purgeLegacyDemoData() {
    const store = getStorage();
    const legacyKeys = [
      'salonbridge_salons',
      'salonbridge_current_salon',
      'salonbridge_auth_session',
      'salonbridge_stylists',
      'salonbridge_catalog',
      'salonbridge_customer_user',
      'salonbridge_registered_customers',
    ];
    for (const k of legacyKeys) {
      try {
        const raw = store.getItem(k);
        if (!raw) continue;
        if (k === 'salonbridge_salons') {
          const obj = safeJsonParse(raw, {});
          let changed = false;
          for (const key of Object.keys(obj)) {
            if (isLegacyDemoSalon(obj[key]) || LEGACY_DEMO_SLUGS.has(key.toLowerCase())) {
              delete obj[key];
              changed = true;
            }
          }
          if (changed) store.setItem(k, JSON.stringify(obj));
        } else {
          const parsed = safeJsonParse(raw, null);
          if (parsed && (parsed.slug === 'my-salon' || parsed.name === 'My Salon' || parsed.salonId === 'my-salon')) {
            store.removeItem(k);
          }
        }
      } catch (_) {}
    }

    // Also migrate any real non-demo v1 salons/customers once, then scrub legacy demo keys
    const v2Salons = safeJsonParse(store.getItem(KEYS.SALONS), {});
    let v2Changed = false;

    try {
      const legacyDb = safeJsonParse(store.getItem('salonbridge_salons'), {});
      const legacyCurr = safeJsonParse(store.getItem('salonbridge_current_salon'), null);
      const legacyCatalog = safeJsonParse(store.getItem('salonbridge_catalog'), []);
      const legacyStylists = safeJsonParse(store.getItem('salonbridge_stylists'), []);

      const migrateCandidate = (item) => {
        if (!item || isLegacyDemoSalon(item)) return;
        const sSlug = String(item.slug || item.id || slugify(item.name)).toLowerCase();
        if (!sSlug || LEGACY_DEMO_SLUGS.has(sSlug) || v2Salons[sSlug]) return;

        const isCurrentLegacy = legacyCurr && (legacyCurr.slug === sSlug || legacyCurr.id === sSlug);
        const addr = String(item.address || '').trim();
        const areaPart = String(item.locationKey || item.area || (addr.split(',')[0] || '')).trim();
        const cityPart = String(item.city || (addr.split(',').slice(-1)[0] || '') || areaPart).trim();

        v2Salons[sSlug] = {
          id: sSlug,
          slug: sSlug,
          name: item.name,
          email: String(item.email || '').toLowerCase(),
          passwordHash: /^[0-9a-f]{16}$/.test(String(item.passwordHash || '')) ? item.passwordHash : '',
          phone: item.phone || '',
          ownerName: item.manager || item.ownerName || 'Salon Owner',
          address: addr || `${areaPart}${cityPart ? ', ' + cityPart : ''}`,
          city: cityPart || 'Local',
          area: areaPart || cityPart || 'Central',
          pincode: item.pincode || '',
          lat: item.lat ?? null,
          lng: item.lng ?? null,
          genderFocus: item.genderKey || item.gender || 'unisex',
          tagline: item.tagline || 'Hair, grooming & beauty services',
          badge: 'Verified Partner',
          status: 'active',
          rating: item.rating || '5.0',
          reviewsCount: Number(item.reviews || 0) || 0,
          qrScanCount: 0,
          qrVersion: 1,
          qrGeneratedAt: item.registeredAt || new Date().toISOString(),
          slotConfig: { openTime: '09:30', closeTime: '21:00', intervalMinutes: 30, maxConcurrent: 2, closedDays: [], blockedSlots: {} },
          stylists: (Array.isArray(item.stylists) && item.stylists.length ? item.stylists : isCurrentLegacy ? legacyStylists : []).map((st, idx) => ({
            id: st.id || 'sty_m_' + idx,
            name: st.name || 'Stylist',
            role: st.role || 'Stylist',
            chair: st.chair || `Chair ${idx + 1}`,
            status: st.status || 'available',
          })),
          services: (Array.isArray(item.services) && item.services.length ? item.services : isCurrentLegacy ? legacyCatalog : []).map((svc) => ({
            id: svc.id || 'svc_m_' + Math.random().toString(36).slice(2, 6),
            name: svc.name || 'Salon Service',
            category: ['hair', 'skin', 'grooming', 'spa'].includes(String(svc.category).toLowerCase()) ? String(svc.category).toLowerCase() : 'hair',
            durationMinutes: parseInt(svc.duration, 10) || 45,
            durationText: svc.duration || '45 mins',
            price: Number(svc.price) || 499,
            desc: svc.desc || 'Salon service',
            active: svc.active !== false,
          })),
          createdAt: item.registeredAt || new Date().toISOString(),
          updatedAt: Date.now(),
        };
        v2Changed = true;
      };

      Object.values(legacyDb).forEach(migrateCandidate);
      if (legacyCurr) migrateCandidate(legacyCurr);
    } catch (_) {}

    for (const key of Object.keys(v2Salons)) {
      if (isLegacyDemoSalon(v2Salons[key]) || LEGACY_DEMO_SLUGS.has(key.toLowerCase())) {
        delete v2Salons[key];
        v2Changed = true;
      }
    }
    if (v2Changed) {
      store.setItem(KEYS.SALONS, JSON.stringify(v2Salons));
    }
  }

  function readSalonsMap() {
    purgeLegacyDemoData();
    return safeJsonParse(getStorage().getItem(KEYS.SALONS), {});
  }

  function writeSalonsMap(map) {
    getStorage().setItem(KEYS.SALONS, JSON.stringify(map));
  }

  function readCustomersMap() {
    return safeJsonParse(getStorage().getItem(KEYS.CUSTOMERS), {});
  }

  function writeCustomersMap(map) {
    getStorage().setItem(KEYS.CUSTOMERS, JSON.stringify(map));
  }

  function readBookingsList() {
    return safeJsonParse(getStorage().getItem(KEYS.BOOKINGS), []);
  }

  function writeBookingsList(list) {
    getStorage().setItem(KEYS.BOOKINGS, JSON.stringify(list));
  }

  function appendAuditLog(action, target, actor, meta) {
    const store = getStorage();
    const logs = safeJsonParse(store.getItem(KEYS.AUDIT), []);
    logs.unshift({
      id: 'aud_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      timestamp: new Date().toISOString(),
      action,
      target,
      actor: actor || 'system',
      meta: meta || {},
    });
    if (logs.length > 200) logs.length = 200;
    store.setItem(KEYS.AUDIT, JSON.stringify(logs));
  }

  function getAuditLogs() {
    return safeJsonParse(getStorage().getItem(KEYS.AUDIT), []);
  }

  function emitSync(type, detail) {
    const payload = {
      type,
      detail: detail || {},
      ts: Date.now(),
    };
    try {
      getStorage().setItem(KEYS.LAST_EVENT, JSON.stringify(payload));
    } catch (_) {}
    try {
      const ch = getBroadcastChannel();
      if (ch) ch.postMessage(payload);
    } catch (_) {}
  }

  function subscribeSync(handler) {
    if (typeof window === 'undefined') return () => {};
    let lastFingerprint = [
      getStorage().getItem(KEYS.LAST_EVENT) || '',
      getStorage().getItem(KEYS.BOOKINGS) || '',
      getStorage().getItem(KEYS.SALONS) || '',
    ].join('|');

    const updateFingerprint = () => {
      lastFingerprint = [
        getStorage().getItem(KEYS.LAST_EVENT) || '',
        getStorage().getItem(KEYS.BOOKINGS) || '',
        getStorage().getItem(KEYS.SALONS) || '',
      ].join('|');
    };

    const emitIfChanged = (type) => {
      const next = [
        getStorage().getItem(KEYS.LAST_EVENT) || '',
        getStorage().getItem(KEYS.BOOKINGS) || '',
        getStorage().getItem(KEYS.SALONS) || '',
      ].join('|');
      if (next !== lastFingerprint) {
        lastFingerprint = next;
        handler({ type, ts: Date.now() });
      }
    };

    const onMessage = (evt) => {
      updateFingerprint();
      if (evt && evt.data) handler(evt.data);
    };
    const onStorage = (evt) => {
      if (!evt || !evt.key) return;
      if (
        evt.key === KEYS.SALONS ||
        evt.key === KEYS.BOOKINGS ||
        evt.key === KEYS.CUSTOMERS ||
        evt.key === KEYS.LAST_EVENT
      ) {
        updateFingerprint();
        const parsed = evt.key === KEYS.LAST_EVENT ? safeJsonParse(evt.newValue, null) : { type: 'STORAGE_CHANGED', key: evt.key, ts: Date.now() };
        handler(parsed || { type: 'STORAGE_CHANGED', ts: Date.now() });
      }
    };
    const onFocus = () => {
      updateFingerprint();
      handler({ type: 'WINDOW_FOCUS', ts: Date.now() });
    };
    const onPageShow = () => {
      updateFingerprint();
      handler({ type: 'PAGE_SHOW', ts: Date.now() });
    };
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        updateFingerprint();
        handler({ type: 'VISIBILITY_VISIBLE', ts: Date.now() });
      }
    };

    const ch = getBroadcastChannel();
    if (ch) ch.addEventListener('message', onMessage);
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onPageShow);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    const pollId = typeof window.setInterval === 'function' ? window.setInterval(() => emitIfChanged('SYNC_POLL'), 1800) : null;

    return () => {
      if (ch) ch.removeEventListener('message', onMessage);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onPageShow);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
      if (pollId !== null && typeof window.clearInterval === 'function') {
        window.clearInterval(pollId);
      }
    };
  }

  // -------------------------------------------------------------
  // SALON REGISTRATION, CREDENTIAL LOGIN, AND QR WORKFLOW
  // -------------------------------------------------------------
  function registerSalon(input) {
    const name = String(input.name || '').trim();
    const email = String(input.email || '').trim().toLowerCase();
    const password = String(input.password || '').trim();
    const phone = String(input.phone || '').trim();
    const address = String(input.address || '').trim();
    const city = String(input.city || '').trim();
    const area = String(input.area || '').trim();
    const pincode = String(input.pincode || '').trim();
    const ownerName = String(input.ownerName || input.manager || '').trim() || 'Salon Owner';
    const genderFocus = input.genderFocus || input.gender || 'unisex';
    const tagline = String(input.tagline || '').trim() || 'Hair, grooming & beauty services';
    const upiId = String(input.upiId || '').trim();

    if (name.length < 2) throw new Error('Salon business name is required.');
    if (!email || !email.includes('@') || !email.includes('.')) {
      throw new Error('Valid official email address is required.');
    }
    if (password.length < 4) {
      throw new Error('Please set a password of at least 4 characters for your salon login.');
    }
    const cleanPhone = phone.replace(/[^0-9]/g, '');
    if (cleanPhone.length < 10) {
      throw new Error('Valid 10-digit contact phone or WhatsApp number is required.');
    }
    if (!city && !address) {
      throw new Error('Salon city and address location are required.');
    }

    const map = readSalonsMap();
    const duplicateEmail = Object.values(map).find((s) => (s.email || '').toLowerCase() === email);
    if (duplicateEmail) {
      throw new Error(`An account with email "${email}" already exists (${duplicateEmail.name}). Please sign in instead.`);
    }

    const baseSlug = slugify(name + (area ? '-' + area : city ? '-' + city : '')) || 'salon';
    let slug = baseSlug;
    let counter = 2;
    while (map[slug] || LEGACY_DEMO_SLUGS.has(slug)) {
      slug = `${baseSlug}-${counter++}`;
    }

    const resolvedCity = city || (address.split(',').slice(-1)[0] || '').trim() || 'Local';
    const resolvedArea = area || (address.split(',')[0] || '').trim() || resolvedCity;

    const now = new Date().toISOString();
    const salon = {
      id: slug,
      slug,
      name,
      email,
      passwordHash: hashCredential(password),
      phone,
      ownerName,
      address: address || `${resolvedArea}, ${resolvedCity}`,
      city: resolvedCity,
      area: resolvedArea,
      pincode,
      lat: typeof input.lat === 'number' && Number.isFinite(input.lat) ? input.lat : null,
      lng: typeof input.lng === 'number' && Number.isFinite(input.lng) ? input.lng : null,
      genderFocus,
      tagline,
      upiId,
      badge: 'Verified Partner',
      status: 'active',
      rating: '5.0',
      reviewsCount: 0,
      qrScanCount: 0,
      qrVersion: 1,
      qrGeneratedAt: now,
      slotConfig: {
        openTime: input.openTime || '09:30',
        closeTime: input.closeTime || '21:00',
        intervalMinutes: Number(input.intervalMinutes) || 30,
        maxConcurrent: Number(input.maxConcurrent) || 2,
        closedDays: [],
        blockedSlots: {},
      },
      stylists: [],
      services: [],
      createdAt: now,
      updatedAt: Date.now(),
    };

    map[slug] = salon;
    writeSalonsMap(map);
    getStorage().setItem(KEYS.ACTIVE_SALON, slug);

    appendAuditLog('SALON_REGISTERED', salon.name, email, { slug, city: salon.city });
    appendAuditLog('QR_GENERATED', salon.name, email, { slug, qrVersion: salon.qrVersion });
    emitSync('SALON_REGISTERED', { salonSlug: slug });

    return salon;
  }

  function loginSalon(emailInput, passwordInput) {
    const identifier = String(emailInput || '').trim().toLowerCase();
    const password = String(passwordInput || '').trim();
    if (!identifier) throw new Error('Please enter your registered salon email.');
    if (!password) throw new Error('Please enter your account password.');

    const map = readSalonsMap();
    const idDigits = identifier.replace(/[^0-9]/g, '');
    const match = Object.values(map).find((s) => {
      if ((s.email || '').toLowerCase() === identifier) return true;
      const phoneDigits = String(s.phone || '').replace(/[^0-9]/g, '');
      if (idDigits.length < 10 || phoneDigits.length < 10) return false;
      return phoneDigits === idDigits || phoneDigits.slice(-10) === idDigits.slice(-10);
    });

    if (!match) {
      throw new Error(`No registered salon found for "${identifier}". Please register your salon first.`);
    }

    if (match.passwordHash && match.passwordHash !== hashCredential(password)) {
      throw new Error('Incorrect password. Please check your credentials and try again.');
    }

    if (!match.passwordHash) {
      match.passwordHash = hashCredential(password);
    }

    if (match.status === 'suspended') {
      throw new Error('This salon account is suspended by platform admin.');
    }

    // Generate/refresh a fresh working QR token/timestamp on EVERY salon login!
    match.qrVersion = (match.qrVersion || 0) + 1;
    match.qrGeneratedAt = new Date().toISOString();
    match.lastLoginAt = match.qrGeneratedAt;

    map[match.slug] = match;
    writeSalonsMap(map);
    getStorage().setItem(KEYS.ACTIVE_SALON, match.slug);

    appendAuditLog('SALON_LOGIN_QR_GENERATED', match.name, match.email, {
      slug: match.slug,
      qrVersion: match.qrVersion,
    });
    emitSync('SALON_LOGIN', { salonSlug: match.slug });

    return match;
  }

  function logoutSalon() {
    getStorage().removeItem(KEYS.ACTIVE_SALON);
  }

  function getActiveSalon() {
    const slug = getStorage().getItem(KEYS.ACTIVE_SALON);
    if (!slug || LEGACY_DEMO_SLUGS.has(slug)) return null;
    const map = readSalonsMap();
    return map[slug] || null;
  }

  function getSalonBySlug(slug) {
    if (!slug || LEGACY_DEMO_SLUGS.has(slug)) return null;
    const map = readSalonsMap();
    return map[slug] || null;
  }

  function listSalons(includeSuspended) {
    const map = readSalonsMap();
    return Object.values(map)
      .filter((s) => !isLegacyDemoSalon(s))
      .filter((s) => includeSuspended || s.status !== 'suspended')
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function updateSalonProfile(slug, updates) {
    const map = readSalonsMap();
    const salon = map[slug];
    if (!salon) throw new Error('Salon not found.');

    const updated = {
      ...salon,
      name: updates.name !== undefined ? String(updates.name).trim() || salon.name : salon.name,
      email: updates.email !== undefined ? String(updates.email).trim().toLowerCase() : salon.email,
      phone: updates.phone !== undefined ? String(updates.phone).trim() : salon.phone,
      ownerName: updates.ownerName !== undefined ? String(updates.ownerName).trim() : salon.ownerName,
      address: updates.address !== undefined ? String(updates.address).trim() : salon.address,
      city: updates.city !== undefined ? String(updates.city).trim() : salon.city,
      area: updates.area !== undefined ? String(updates.area).trim() : salon.area,
      pincode: updates.pincode !== undefined ? String(updates.pincode).trim() : salon.pincode,
      lat: updates.lat !== undefined ? updates.lat : salon.lat,
      lng: updates.lng !== undefined ? updates.lng : salon.lng,
      genderFocus: updates.genderFocus !== undefined ? updates.genderFocus : salon.genderFocus,
      tagline: updates.tagline !== undefined ? String(updates.tagline).trim() : salon.tagline,
      upiId: updates.upiId !== undefined ? String(updates.upiId).trim() : salon.upiId || '',
      updatedAt: Date.now(),
    };

    map[slug] = updated;
    writeSalonsMap(map);
    appendAuditLog('SALON_PROFILE_UPDATED', updated.name, updated.email, { slug });
    emitSync('SALON_UPDATED', { salonSlug: slug });
    return updated;
  }

  function setSalonStatus(slug, status) {
    const map = readSalonsMap();
    if (!map[slug]) return null;
    map[slug].status = status;
    map[slug].updatedAt = Date.now();
    writeSalonsMap(map);
    appendAuditLog(`SALON_STATUS_${status.toUpperCase()}`, map[slug].name, 'admin', { slug });
    emitSync('SALON_UPDATED', { salonSlug: slug });
    return map[slug];
  }

  function deleteSalon(slug) {
    const map = readSalonsMap();
    const target = map[slug];
    if (!target) return;
    delete map[slug];
    writeSalonsMap(map);
    if (getStorage().getItem(KEYS.ACTIVE_SALON) === slug) {
      getStorage().removeItem(KEYS.ACTIVE_SALON);
    }
    appendAuditLog('SALON_REMOVED', target.name, 'admin', { slug });
    emitSync('SALON_UPDATED', { salonSlug: slug });
  }

  function incrementQrScan(slug) {
    const map = readSalonsMap();
    if (!map[slug]) return;
    map[slug].qrScanCount = (map[slug].qrScanCount || 0) + 1;
    writeSalonsMap(map);
    emitSync('QR_SCANNED', { salonSlug: slug });
  }

  // -------------------------------------------------------------
  // STYLISTS MANAGEMENT (PER SALON)
  // -------------------------------------------------------------
  function saveStylists(slug, stylists) {
    const map = readSalonsMap();
    if (!map[slug]) throw new Error('Salon not found.');
    map[slug].stylists = stylists;
    map[slug].updatedAt = Date.now();
    writeSalonsMap(map);
    emitSync('STYLISTS_UPDATED', { salonSlug: slug });
    return map[slug];
  }

  function addStylist(slug, stylistInput) {
    const map = readSalonsMap();
    const salon = map[slug];
    if (!salon) throw new Error('Salon not found.');
    const name = String(stylistInput.name || '').trim();
    if (!name) throw new Error('Stylist name is required.');
    const stylist = {
      id: 'sty_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      name,
      role: String(stylistInput.role || '').trim() || 'Stylist',
      chair: String(stylistInput.chair || '').trim() || `Chair ${(salon.stylists || []).length + 1}`,
      status: stylistInput.status || 'available',
    };
    salon.stylists = [...(salon.stylists || []), stylist];
    salon.updatedAt = Date.now();
    writeSalonsMap(map);
    appendAuditLog('STYLIST_ADDED', `${salon.name}: ${stylist.name}`, salon.email, { slug });
    emitSync('STYLISTS_UPDATED', { salonSlug: slug });
    return stylist;
  }

  function updateStylist(slug, stylistId, patch) {
    const map = readSalonsMap();
    const salon = map[slug];
    if (!salon) return null;
    salon.stylists = (salon.stylists || []).map((st) => (st.id === stylistId ? { ...st, ...patch } : st));
    salon.updatedAt = Date.now();
    writeSalonsMap(map);
    emitSync('STYLISTS_UPDATED', { salonSlug: slug });
    return salon;
  }

  function deleteStylist(slug, stylistId) {
    const map = readSalonsMap();
    const salon = map[slug];
    if (!salon) return null;
    salon.stylists = (salon.stylists || []).filter((st) => st.id !== stylistId);
    salon.updatedAt = Date.now();
    writeSalonsMap(map);
    emitSync('STYLISTS_UPDATED', { salonSlug: slug });
    return salon;
  }

  // -------------------------------------------------------------
  // MENU / SERVICES MANAGEMENT (LIVE SYNCED TO CUSTOMER)
  // -------------------------------------------------------------
  function parseDurationMinutes(durationVal) {
    if (typeof durationVal === 'number' && Number.isFinite(durationVal)) return Math.max(5, Math.round(durationVal));
    const m = String(durationVal || '').match(/\d+/);
    return m ? Math.max(5, parseInt(m[0], 10)) : 45;
  }

  function normalizeService(input) {
    const durationMinutes = parseDurationMinutes(input.durationMinutes || input.duration || input.durationText);
    return {
      id: input.id || 'svc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      name: String(input.name || 'Salon Service').trim(),
      category: ['hair', 'skin', 'grooming', 'spa'].includes(String(input.category || '').toLowerCase())
        ? String(input.category).toLowerCase()
        : 'hair',
      durationMinutes,
      durationText: input.durationText || input.duration || `${durationMinutes} mins`,
      price: Math.max(1, Math.round(Number(input.price) || 499)),
      desc: String(input.desc || input.description || 'Professional salon service').trim(),
      active: input.active !== false,
    };
  }

  function saveServices(slug, services) {
    const map = readSalonsMap();
    if (!map[slug]) throw new Error('Salon not found.');
    map[slug].services = services.map(normalizeService);
    map[slug].updatedAt = Date.now();
    writeSalonsMap(map);
    emitSync('MENU_UPDATED', { salonSlug: slug });
    return map[slug];
  }

  function addService(slug, svcInput) {
    const map = readSalonsMap();
    const salon = map[slug];
    if (!salon) throw new Error('Salon not found.');
    const svc = normalizeService(svcInput);
    salon.services = [svc, ...(salon.services || [])];
    salon.updatedAt = Date.now();
    writeSalonsMap(map);
    appendAuditLog('MENU_UPDATED', `${salon.name}: added "${svc.name}" (₹${svc.price})`, salon.email, { slug });
    emitSync('MENU_UPDATED', { salonSlug: slug });
    return svc;
  }

  function addBulkServices(slug, itemsArray) {
    const map = readSalonsMap();
    const salon = map[slug];
    if (!salon) throw new Error('Salon not found.');
    const added = (itemsArray || []).map(normalizeService);
    salon.services = [...added, ...(salon.services || [])];
    salon.updatedAt = Date.now();
    writeSalonsMap(map);
    appendAuditLog('MENU_IMPORTED', `${salon.name}: +${added.length} services published`, salon.email, { slug, count: added.length });
    emitSync('MENU_UPDATED', { salonSlug: slug });
    return added;
  }

  function updateService(slug, serviceId, patch) {
    const map = readSalonsMap();
    const salon = map[slug];
    if (!salon) return null;
    salon.services = (salon.services || []).map((svc) =>
      svc.id === serviceId ? normalizeService({ ...svc, ...patch, id: svc.id }) : svc,
    );
    salon.updatedAt = Date.now();
    writeSalonsMap(map);
    appendAuditLog('MENU_UPDATED', `${salon.name}: updated menu item`, salon.email, { slug, serviceId });
    emitSync('MENU_UPDATED', { salonSlug: slug });
    return salon;
  }

  function deleteService(slug, serviceId) {
    const map = readSalonsMap();
    const salon = map[slug];
    if (!salon) return null;
    salon.services = (salon.services || []).filter((svc) => svc.id !== serviceId);
    salon.updatedAt = Date.now();
    writeSalonsMap(map);
    appendAuditLog('MENU_UPDATED', `${salon.name}: removed service`, salon.email, { slug, serviceId });
    emitSync('MENU_UPDATED', { salonSlug: slug });
    return salon;
  }

  function adjustAllPrices(slug, pct) {
    const map = readSalonsMap();
    const salon = map[slug];
    if (!salon) return null;
    const multiplier = 1 + Number(pct || 0) / 100;
    if (!Number.isFinite(multiplier) || multiplier <= 0) return salon;
    salon.services = (salon.services || []).map((svc) => ({
      ...svc,
      price: Math.max(10, Math.round((Number(svc.price) || 100) * multiplier)),
    }));
    salon.updatedAt = Date.now();
    writeSalonsMap(map);
    appendAuditLog('MENU_BULK_PRICE_ADJUST', `${salon.name}: ${pct}% adjustment`, salon.email, { slug, pct });
    emitSync('MENU_UPDATED', { salonSlug: slug });
    return salon;
  }

  // -------------------------------------------------------------
  // SLOTS & AVAILABILITY ENGINE
  // -------------------------------------------------------------
  function parseTimeToMinutes(hhmm) {
    const parts = String(hhmm || '09:30').split(':');
    const h = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return 570;
    return h * 60 + m;
  }

  function minutesTo24h(mins) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }

  function minutesTo12h(mins) {
    let h = Math.floor(mins / 60);
    const m = mins % 60;
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12;
    if (h === 0) h = 12;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ' ' + ampm;
  }

  function todayIsoDate() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function updateSlotConfig(slug, patch) {
    const map = readSalonsMap();
    const salon = map[slug];
    if (!salon) throw new Error('Salon not found.');
    const cur = salon.slotConfig || {
      openTime: '09:30',
      closeTime: '21:00',
      intervalMinutes: 30,
      maxConcurrent: 2,
      closedDays: [],
      blockedSlots: {},
    };
    salon.slotConfig = {
      ...cur,
      openTime: patch.openTime || cur.openTime,
      closeTime: patch.closeTime || cur.closeTime,
      intervalMinutes: patch.intervalMinutes ? Math.max(15, Number(patch.intervalMinutes)) : cur.intervalMinutes,
      maxConcurrent: patch.maxConcurrent ? Math.max(1, Number(patch.maxConcurrent)) : cur.maxConcurrent,
      closedDays: Array.isArray(patch.closedDays) ? patch.closedDays : cur.closedDays || [],
      blockedSlots: patch.blockedSlots || cur.blockedSlots || {},
    };
    salon.updatedAt = Date.now();
    writeSalonsMap(map);
    appendAuditLog('SLOTS_CONFIG_UPDATED', salon.name, salon.email, { slug });
    emitSync('SLOTS_UPDATED', { salonSlug: slug });
    return salon;
  }

  function toggleBlockedSlot(slug, dateStr, slotKey) {
    const map = readSalonsMap();
    const salon = map[slug];
    if (!salon) throw new Error('Salon not found.');
    if (!salon.slotConfig) {
      salon.slotConfig = { openTime: '09:30', closeTime: '21:00', intervalMinutes: 30, maxConcurrent: 2, blockedSlots: {} };
    }
    const blocked = salon.slotConfig.blockedSlots || {};
    const dayBlocked = { ...(blocked[dateStr] || {}) };
    if (dayBlocked[slotKey]) {
      delete dayBlocked[slotKey];
    } else {
      dayBlocked[slotKey] = true;
    }
    blocked[dateStr] = dayBlocked;
    salon.slotConfig.blockedSlots = blocked;
    salon.updatedAt = Date.now();
    writeSalonsMap(map);
    emitSync('SLOTS_UPDATED', { salonSlug: slug, date: dateStr });
    return Boolean(dayBlocked[slotKey]);
  }

  function computeSalonSlots(slug, dateStr, opts) {
    const salon = typeof slug === 'object' ? slug : getSalonBySlug(slug);
    if (!salon) return [];
    const targetDate = dateStr || todayIsoDate();
    const options = opts || {};

    const cfg = salon.slotConfig || {};
    const openMin = parseTimeToMinutes(cfg.openTime || '09:30');
    const closeMin = parseTimeToMinutes(cfg.closeTime || '21:00');
    const interval = Math.max(15, Number(cfg.intervalMinutes) || 30);
    const activeStylistCount = (salon.stylists || []).filter((st) => st.status !== 'leave').length;
    const maxConcurrent = Math.max(1, Number(cfg.maxConcurrent) || Math.max(1, activeStylistCount || 2));
    const dayBlocked = (cfg.blockedSlots && cfg.blockedSlots[targetDate]) || {};

    const bookings = readBookingsList().filter(
      (b) =>
        b.salonSlug === salon.slug &&
        b.date === targetDate &&
        b.status !== 'cancelled' &&
        b.status !== 'no-show',
    );

    const isToday = targetDate === todayIsoDate();
    const now = new Date();
    const nowMins = now.getHours() * 60 + now.getMinutes();

    const result = [];
    for (let t = openMin; t + 15 <= closeMin; t += interval) {
      const key = minutesTo24h(t);
      const label = minutesTo12h(t);
      const slotBookings = bookings.filter((b) => b.slotKey === key || b.slotTime === label);
      const bookedCount = slotBookings.length;
      const isBlocked = Boolean(dayBlocked[key]);
      const isPast = Boolean(options.hidePast && isToday && t <= nowMins + 5);

      let stylistConflict = false;
      if (options.stylistName && options.stylistName !== 'Any Available Stylist') {
        stylistConflict = slotBookings.some((b) => b.stylistName === options.stylistName);
      }

      const availableSpots = Math.max(0, maxConcurrent - bookedCount);
      const isFull = availableSpots <= 0 || stylistConflict;
      const available = !isBlocked && !isFull && !isPast;

      result.push({
        key,
        label,
        minutes: t,
        bookedCount,
        maxConcurrent,
        availableSpots,
        isBlocked,
        isPast,
        isFull,
        stylistConflict,
        available,
        bookings: slotBookings,
      });
    }
    return result;
  }

  // -------------------------------------------------------------
  // ORDERS / BOOKINGS STORE (SYNCED BETWEEN CUSTOMER & SALON)
  // -------------------------------------------------------------
  function createBooking(input) {
    const salon = getSalonBySlug(input.salonSlug);
    if (!salon) throw new Error('Selected salon not found.');

    const mode = input.mode === 'walkin' ? 'walkin' : 'scheduled';
    const date = input.date || todayIsoDate();
    const slotKey = input.slotKey || '';
    const slotTime = input.slotTime || (mode === 'walkin' ? 'Immediate Walk-In' : '10:30 AM');
    const stylistName = input.stylistName || 'Any Available Stylist';

    if (mode === 'scheduled' && slotKey) {
      const slots = computeSalonSlots(salon, date, { stylistName });
      const targetSlot = slots.find((s) => s.key === slotKey);
      if (targetSlot && !targetSlot.available) {
        throw new Error(
          targetSlot.isBlocked
            ? 'This slot has been blocked by the salon. Please pick another time.'
            : 'This time slot is already full. Please select another slot.',
        );
      }
    }

    const bookingCode =
      (mode === 'walkin' && input.desk === 'Counter Walk-In' ? 'WI-' : 'SB-') +
      Math.random().toString(36).slice(2, 6).toUpperCase() +
      String(Date.now()).slice(-2);

    const services = Array.isArray(input.services) ? input.services : [];
    const totalAmount = services.reduce((sum, s) => sum + (Number(s.price) || 0), 0);
    const serviceNames = services.map((s) => s.name).join(' + ') || input.serviceName || 'Salon Service';
    const totalDurationMins = services.reduce((sum, s) => sum + (parseDurationMinutes(s.durationMinutes || s.durationText) || 30), 0);

    const price = totalAmount || Number(input.price) || 0;
    const paymentMode = input.paymentMode || 'Pay at Salon Desk';
    const isOnlinePayment = String(paymentMode).toLowerCase().includes('online') || String(paymentMode).toLowerCase().includes('upi');
    const paymentQrId = isOnlinePayment ? `pqr_${bookingCode}` : '';

    const record = {
      id: 'bk_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      bookingCode,
      salonSlug: salon.slug,
      salonName: salon.name,
      customerEmail: String(input.customerEmail || '').trim().toLowerCase(),
      customerName: String(input.customerName || 'Customer').trim(),
      customerPhone: String(input.customerPhone || '').trim(),
      customerLocation: String(input.customerLocation || '').trim(),
      serviceIds: services.map((s) => s.id),
      serviceName: serviceNames,
      durationText: `${totalDurationMins || 30} mins`,
      price,
      stylistName,
      date,
      slotKey,
      slotTime,
      mode,
      paymentMode,
      paymentStatus: isOnlinePayment ? 'pending_qr' : 'pay_at_salon',
      paymentQrId,
      paymentRef: '',
      desk: input.desk || 'Online Portal',
      status: mode === 'walkin' ? 'waiting' : 'confirmed',
      createdAt: new Date().toISOString(),
    };

    const list = readBookingsList();
    list.unshift(record);
    writeBookingsList(list);

    appendAuditLog('BOOKING_CREATED', `${salon.name} (${bookingCode})`, record.customerEmail || record.customerPhone, {
      salonSlug: salon.slug,
      slotTime: record.slotTime,
      price: record.price,
    });
    emitSync('BOOKINGS_UPDATED', { salonSlug: salon.slug, bookingId: record.id });
    return record;
  }

  function listAllBookings() {
    return readBookingsList()
      .slice()
      .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
  }

  function listBookingsForSalon(salonSlug) {
    const clean = String(salonSlug || '').trim().toLowerCase();
    if (!clean) return [];
    return listAllBookings().filter((b) => String(b.salonSlug || '').trim().toLowerCase() === clean);
  }

  function getOtherSalonsBookingSummary(excludeSlug) {
    const exclude = String(excludeSlug || '').trim().toLowerCase();
    const map = readSalonsMap();
    const bySlug = {};
    listAllBookings().forEach((b) => {
      const slug = String(b.salonSlug || '').trim().toLowerCase();
      if (!slug || slug === exclude) return;
      if (!bySlug[slug]) {
        const s = map[slug];
        bySlug[slug] = {
          salonSlug: slug,
          salonName: (s && s.name) || b.salonName || slug,
          salonEmail: (s && s.email) || '',
          count: 0,
        };
      }
      bySlug[slug].count += 1;
    });
    return Object.values(bySlug);
  }

  function listBookingsForCustomer(email) {
    const clean = String(email || '').trim().toLowerCase();
    if (!clean) return [];
    return listAllBookings().filter((b) => String(b.customerEmail || '').trim().toLowerCase() === clean);
  }

  function updateBookingStatus(bookingId, newStatus) {
    const list = readBookingsList();
    let updated = null;
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === bookingId) {
        list[i] = { ...list[i], status: newStatus, updatedAt: new Date().toISOString() };
        updated = list[i];
        break;
      }
    }
    if (!updated) return null;
    writeBookingsList(list);
    appendAuditLog('BOOKING_STATUS_UPDATED', `${updated.bookingCode} -> ${newStatus}`, 'staff', {
      salonSlug: updated.salonSlug,
    });
    emitSync('BOOKINGS_UPDATED', { salonSlug: updated.salonSlug, bookingId });
    return updated;
  }

  // -------------------------------------------------------------
  // CUSTOMER AUTH & LOCATION DISCOVERY
  // -------------------------------------------------------------
  function registerOrLoginCustomer(input) {
    const email = String(input.email || '').trim().toLowerCase();
    const location = String(input.location || '').trim();
    const name = String(input.name || '').trim();
    const phone = String(input.phone || '').trim();

    if (!email || !email.includes('@') || !email.includes('.')) {
      throw new Error('Please enter a valid email address.');
    }
    if (!location || location.length < 2) {
      throw new Error('Please enter your city or neighborhood location.');
    }

    const map = readCustomersMap();
    const existing = map[email];
    const resolvedName = name || (existing && existing.name) || email.split('@')[0];
    const resolvedPhone = phone || (existing && existing.phone) || '';

    const customer = {
      email,
      name: resolvedName,
      phone: resolvedPhone,
      location,
      lat: typeof input.lat === 'number' && Number.isFinite(input.lat) ? input.lat : existing?.lat ?? null,
      lng: typeof input.lng === 'number' && Number.isFinite(input.lng) ? input.lng : existing?.lng ?? null,
      registeredAt: existing?.registeredAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    map[email] = customer;
    writeCustomersMap(map);
    getStorage().setItem(KEYS.ACTIVE_CUSTOMER, email);

    appendAuditLog(existing ? 'CUSTOMER_LOGIN' : 'CUSTOMER_REGISTERED', email, email, { location });
    emitSync('CUSTOMERS_UPDATED', { email });
    return customer;
  }

  function loginCustomerByEmail(emailInput, locationOverride) {
    const email = String(emailInput || '').trim().toLowerCase();
    if (!email || !email.includes('@') || !email.includes('.')) {
      throw new Error('Please enter a valid email address.');
    }
    const map = readCustomersMap();
    const existing = map[email];
    if (!existing && !locationOverride) {
      throw new Error(`No account found for "${email}". Please enter your location to register.`);
    }
    const location = String(locationOverride || existing?.location || '').trim();
    return registerOrLoginCustomer({
      email,
      location,
      name: existing?.name,
      phone: existing?.phone,
      lat: existing?.lat,
      lng: existing?.lng,
    });
  }

  function getActiveCustomer() {
    const email = getStorage().getItem(KEYS.ACTIVE_CUSTOMER);
    if (!email) return null;
    const map = readCustomersMap();
    return map[email] || null;
  }

  function updateCustomerLocation(location, lat, lng) {
    const cust = getActiveCustomer();
    if (!cust) return null;
    const map = readCustomersMap();
    map[cust.email] = {
      ...cust,
      location: String(location || cust.location).trim(),
      lat: typeof lat === 'number' && Number.isFinite(lat) ? lat : cust.lat,
      lng: typeof lng === 'number' && Number.isFinite(lng) ? lng : cust.lng,
      updatedAt: new Date().toISOString(),
    };
    writeCustomersMap(map);
    emitSync('CUSTOMERS_UPDATED', { email: cust.email });
    return map[cust.email];
  }

  function logoutCustomer() {
    getStorage().removeItem(KEYS.ACTIVE_CUSTOMER);
  }

  function listCustomers() {
    return Object.values(readCustomersMap());
  }

  function haversineKm(lat1, lng1, lat2, lng2) {
    const toRad = (d) => (d * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function tokenizeLocation(loc) {
    const stopWords = new Set(['road', 'main', 'street', 'cross', 'phase', 'sector', 'layout', 'nagar', 'near', 'india', 'city', 'area']);
    return String(loc || '')
      .toLowerCase()
      .split(/[\s,;/|-]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2 && !stopWords.has(t));
  }

  function findNearbySalons(customerLocation, customerLat, customerLng) {
    const salons = listSalons(false);
    const userTokens = tokenizeLocation(customerLocation);
    const rawUserLoc = String(customerLocation || '').trim().toLowerCase();

    return salons
      .map((s) => {
        const salonFullText = [s.area, s.city, s.address, s.pincode].filter(Boolean).join(' ').toLowerCase();
        const salonTokens = new Set(tokenizeLocation(salonFullText));

        let score = 0;
        const matchedTokens = [];
        for (const tok of userTokens) {
          if (salonTokens.has(tok) || salonFullText.includes(tok)) {
            score += tok.length >= 4 ? 10 : 5;
            matchedTokens.push(tok);
          }
        }
        if (rawUserLoc && salonFullText.includes(rawUserLoc)) {
          score += 20;
        }

        let distanceKm = null;
        if (
          typeof customerLat === 'number' &&
          typeof customerLng === 'number' &&
          typeof s.lat === 'number' &&
          typeof s.lng === 'number'
        ) {
          distanceKm = haversineKm(customerLat, customerLng, s.lat, s.lng);
          if (distanceKm <= 5) score += 25;
          else if (distanceKm <= 15) score += 15;
          else if (distanceKm <= 30) score += 5;
        }

        const isNearby = score > 0 || (distanceKm !== null && distanceKm <= 25);
        let distanceLabel = 'Other Area';
        if (distanceKm !== null) {
          distanceLabel = `${distanceKm.toFixed(1)} km away`;
        } else if (score >= 15) {
          distanceLabel = `In ${s.area || s.city || 'Your Area'}`;
        } else if (matchedTokens.length > 0) {
          distanceLabel = `Near ${s.city || s.area || 'You'}`;
        }

        const activeServices = (s.services || []).filter((svc) => svc.active !== false);
        return {
          ...s,
          activeServices,
          matchScore: score,
          distanceKm,
          distanceLabel,
          isNearby,
        };
      })
      .sort((a, b) => {
        if (a.isNearby !== b.isNearby) return a.isNearby ? -1 : 1;
        if (a.distanceKm !== null && b.distanceKm !== null && a.distanceKm !== b.distanceKm) {
          return a.distanceKm - b.distanceKm;
        }
        if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      });
  }

  // -------------------------------------------------------------
  // COMPACT CROSS-DEVICE QR PAYLOAD CODEC
  // -------------------------------------------------------------
  function utf8ToBase64Url(str) {
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(str, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    }
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  function base64UrlToUtf8(b64u) {
    let b64 = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(b64, 'base64').toString('utf8');
    }
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function encodeQrSnapshot(salon) {
    if (!salon) return '';
    const activeSvcs = (salon.services || []).filter((s) => s.active !== false).slice(0, 20);
    const cfg = salon.slotConfig || {};
    const makeArr = (limit, withDesc) => [
      1,
      salon.slug,
      salon.name,
      salon.address || '',
      salon.city || '',
      salon.area || '',
      salon.phone || '',
      salon.genderFocus || 'unisex',
      (salon.tagline || '').slice(0, 80),
      cfg.openTime || '09:30',
      cfg.closeTime || '21:00',
      cfg.intervalMinutes || 30,
      cfg.maxConcurrent || 2,
      activeSvcs.slice(0, limit).map((s) => [
        s.name.slice(0, 50),
        s.category || 'hair',
        s.durationMinutes || 30,
        s.price || 499,
        withDesc ? (s.desc || '').slice(0, 40) : '',
      ]),
      (salon.stylists || [])
        .filter((st) => st.status !== 'leave')
        .slice(0, 10)
        .map((st) => [st.name.slice(0, 32), (st.role || 'Stylist').slice(0, 30), st.status || 'available']),
      salon.updatedAt || Date.now(),
      salon.upiId || '',
    ];

    let encoded = utf8ToBase64Url(JSON.stringify(makeArr(20, true)));
    if (encoded.length > 1100) {
      encoded = utf8ToBase64Url(JSON.stringify(makeArr(15, false)));
    }
    if (encoded.length > 1100) {
      encoded = utf8ToBase64Url(JSON.stringify(makeArr(8, false)));
    }
    return encoded.length <= 1200 ? encoded : '';
  }

  function decodeQrSnapshot(token) {
    try {
      const jsonStr = base64UrlToUtf8(token);
      const arr = JSON.parse(jsonStr);
      if (!Array.isArray(arr) || arr[0] !== 1 || !arr[1] || !arr[2]) return null;
      const slug = String(arr[1]);
      if (LEGACY_DEMO_SLUGS.has(slug)) return null;

      return {
        id: slug,
        slug,
        name: String(arr[2]),
        address: String(arr[3] || ''),
        city: String(arr[4] || ''),
        area: String(arr[5] || ''),
        phone: String(arr[6] || ''),
        genderFocus: String(arr[7] || 'unisex'),
        tagline: String(arr[8] || ''),
        badge: 'Verified Partner',
        status: 'active',
        rating: '5.0',
        reviewsCount: 0,
        slotConfig: {
          openTime: String(arr[9] || '09:30'),
          closeTime: String(arr[10] || '21:00'),
          intervalMinutes: Number(arr[11]) || 30,
          maxConcurrent: Number(arr[12]) || 2,
          closedDays: [],
          blockedSlots: {},
        },
        services: Array.isArray(arr[13])
          ? arr[13].map((s, idx) =>
              normalizeService({
                id: `qr_svc_${idx}_${slug}`,
                name: s[0],
                category: s[1],
                durationMinutes: s[2],
                price: s[3],
                desc: s[4] || 'Salon service',
                active: true,
              }),
            )
          : [],
        stylists: Array.isArray(arr[14])
          ? arr[14].map((st, idx) => ({
              id: `qr_sty_${idx}_${slug}`,
              name: st[0],
              role: st[1] || 'Stylist',
              chair: `Chair ${idx + 1}`,
              status: st[2] || 'available',
            }))
          : [],
        updatedAt: Number(arr[15]) || Date.now(),
        upiId: String(arr[16] || ''),
        hydratedFromQr: true,
      };
    } catch (_) {
      return null;
    }
  }

  function importQrSalonIfNeeded(token, slugHint) {
    const decoded = decodeQrSnapshot(token);
    const map = readSalonsMap();
    const targetSlug = (decoded && decoded.slug) || slugHint;
    if (!targetSlug || LEGACY_DEMO_SLUGS.has(targetSlug)) return null;

    const existing = map[targetSlug];
    if (decoded) {
      if (!existing || ((decoded.updatedAt || 0) > (existing.updatedAt || 0) && existing.hydratedFromQr)) {
        // Merge safely without erasing owner credentials if this browser owns the salon
        map[targetSlug] = existing
          ? {
              ...existing,
              services: existing.services?.length ? existing.services : decoded.services,
              stylists: existing.stylists?.length ? existing.stylists : decoded.stylists,
            }
          : decoded;
        writeSalonsMap(map);
        emitSync('SALON_HYDRATED_FROM_QR', { salonSlug: targetSlug });
      }
      return map[targetSlug];
    }
    return existing || null;
  }

  function resolveCustomerBaseUrl() {
    if (typeof window !== 'undefined' && window.location) {
      try {
        return new URL('../customer/', window.location.href).href.split('?')[0].split('#')[0];
      } catch (_) {}
    }
    return 'https://amitmohite078-bot.github.io/id1/customer/';
  }

  // -------------------------------------------------------------
  // AUTO-LOCATION DETECTION (GPS + PHOTON/BIGDATACLOUD + IP FALLBACK)
  // -------------------------------------------------------------
  async function reverseGeocodeCoords(lat, lng) {
    // 1. Try Photon (OSM CORS-enabled reverse geocoder)
    try {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 4500) : null;
      const r = await fetch(`https://photon.komoot.io/reverse?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}`, ctrl ? { signal: ctrl.signal } : undefined);
      if (timer) clearTimeout(timer);
      if (r.ok) {
        const data = await r.json();
        const props = data?.features?.[0]?.properties;
        if (props) {
          const city = props.city || props.town || props.county || props.state || '';
          const area = props.locality || props.district || props.suburb || props.neighbourhood || props.name || city;
          const street = props.name && props.name !== area && props.name !== city ? props.name : '';
          const address = [street, area, city, props.postcode].filter((v, i, a) => v && a.indexOf(v) === i).join(', ');
          if (city || area) {
            return {
              lat,
              lng,
              city: city || area,
              area: area || city,
              street,
              pincode: props.postcode || '',
              address: address || `${area}, ${city}`,
              formattedLocation: [area && area !== city ? area : '', city].filter(Boolean).join(', ') || address,
              source: 'gps',
            };
          }
        }
      }
    } catch (_) {}

    // 2. Fallback: BigDataCloud client reverse geocoder
    try {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 4500) : null;
      const r = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lng)}&localityLanguage=en`, ctrl ? { signal: ctrl.signal } : undefined);
      if (timer) clearTimeout(timer);
      if (r.ok) {
        const b = await r.json();
        const city = b.city || b.principalSubdivision || '';
        const area = (b.locality && b.locality !== city ? b.locality : '') || city;
        const address = [area && area !== city ? area : '', city, b.principalSubdivision, b.postcode].filter(Boolean).join(', ');
        if (city || area) {
          return {
            lat,
            lng,
            city: city || area,
            area: area || city,
            street: '',
            pincode: b.postcode || '',
            address: address || city,
            formattedLocation: [area && area !== city ? area : '', city].filter(Boolean).join(', ') || city,
            source: 'gps',
          };
        }
      }
    } catch (_) {}

    return null;
  }

  async function detectIpLocationFallback() {
    // 1. GeoJS
    try {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 4500) : null;
      const r = await fetch('https://get.geojs.io/v1/ip/geo.json', ctrl ? { signal: ctrl.signal } : undefined);
      if (timer) clearTimeout(timer);
      if (r.ok) {
        const g = await r.json();
        const city = String(g.city || '').trim();
        const region = String(g.region || '').trim();
        const lat = Number(g.latitude);
        const lng = Number(g.longitude);
        if (city || region) {
          return {
            lat: Number.isFinite(lat) ? lat : null,
            lng: Number.isFinite(lng) ? lng : null,
            city: city || region,
            area: city || region,
            street: '',
            pincode: '',
            address: [city, region].filter(Boolean).join(', '),
            formattedLocation: [city, region].filter(Boolean).join(', '),
            source: 'network',
          };
        }
      }
    } catch (_) {}

    // 2. ipwho.is fallback
    try {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 4500) : null;
      const r = await fetch('https://ipwho.is/', ctrl ? { signal: ctrl.signal } : undefined);
      if (timer) clearTimeout(timer);
      if (r.ok) {
        const w = await r.json();
        if (w.success !== false && (w.city || w.region)) {
          const city = String(w.city || '').trim();
          const region = String(w.region || '').trim();
          return {
            lat: Number.isFinite(Number(w.latitude)) ? Number(w.latitude) : null,
            lng: Number.isFinite(Number(w.longitude)) ? Number(w.longitude) : null,
            city: city || region,
            area: city || region,
            street: '',
            pincode: w.postal || '',
            address: [city, region].filter(Boolean).join(', '),
            formattedLocation: [city, region].filter(Boolean).join(', '),
            source: 'network',
          };
        }
      }
    } catch (_) {}

    return null;
  }

  async function detectCurrentLocation() {
    const getBrowserPosition = () =>
      new Promise((resolve) => {
        if (typeof navigator === 'undefined' || !navigator.geolocation) {
          resolve(null);
          return;
        }
        navigator.geolocation.getCurrentPosition(
          (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
          () => resolve(null),
          { enableHighAccuracy: false, timeout: 5500, maximumAge: 300000 },
        );
      });

    const coords = await getBrowserPosition();
    if (coords) {
      const geo = await reverseGeocodeCoords(coords.lat, coords.lng);
      if (geo) return geo;
    }

    const ipLoc = await detectIpLocationFallback();
    if (ipLoc) {
      if (coords && (!ipLoc.lat || !ipLoc.lng)) {
        ipLoc.lat = coords.lat;
        ipLoc.lng = coords.lng;
      }
      return ipLoc;
    }

    if (coords) {
      return {
        lat: coords.lat,
        lng: coords.lng,
        city: '',
        area: '',
        street: '',
        pincode: '',
        address: `${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}`,
        formattedLocation: `${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}`,
        source: 'coords',
      };
    }

    throw new Error('Unable to auto-detect location automatically. Please type your city and area manually.');
  }

  function buildCustomerQrUrl(salon, desk, customBaseUrl) {
    if (!salon || !salon.slug) return '';
    const base = customBaseUrl || resolveCustomerBaseUrl();
    const deskName = desk || 'Front Desk Counter';
    const shortUrl = `${base}?qr=1&salon=${encodeURIComponent(salon.slug)}&desk=${encodeURIComponent(deskName)}`;
    const snapshot = encodeQrSnapshot(salon);
    if (!snapshot) return shortUrl;
    const fullUrl = `${shortUrl}&p=${snapshot}`;
    return fullUrl.length <= 1450 ? fullUrl : shortUrl;
  }

  function encodeBookingTransfer(booking) {
    if (!booking || !booking.salonSlug || !booking.bookingCode) return '';
    const arr = [
      1,
      booking.salonSlug,
      booking.salonName || '',
      booking.bookingCode,
      booking.customerEmail || '',
      booking.customerName || 'Customer',
      booking.customerPhone || '',
      booking.customerLocation || '',
      booking.serviceName || 'Salon Service',
      booking.durationText || '30 mins',
      Number(booking.price) || 0,
      booking.stylistName || 'Any Available Stylist',
      booking.date || todayIsoDate(),
      booking.slotKey || '',
      booking.slotTime || 'Confirmed Slot',
      booking.mode || 'scheduled',
      booking.paymentMode || 'Pay at Salon Desk',
      booking.desk || 'Online Portal',
      booking.status || 'confirmed',
      booking.createdAt || new Date().toISOString(),
      booking.paymentStatus || 'pay_at_salon',
      booking.paymentRef || '',
      booking.paymentQrId || '',
    ];
    return utf8ToBase64Url(JSON.stringify(arr));
  }

  function decodeBookingTransfer(rawOrUrl) {
    let token = String(rawOrUrl || '').trim();
    if (!token) return null;
    if (token.includes('import_booking=')) {
      try {
        const u = new URL(token);
        token = u.searchParams.get('import_booking') || token;
      } catch (_) {
        const m = token.match(/import_booking=([A-Za-z0-9_-]+)/);
        if (m) token = m[1];
      }
    }
    try {
      const arr = JSON.parse(base64UrlToUtf8(token));
      if (!Array.isArray(arr) || arr[0] !== 1 || !arr[1] || !arr[3]) return null;
      return {
        id: 'bk_imp_' + String(arr[3]).replace(/[^a-zA-Z0-9]/g, ''),
        salonSlug: String(arr[1]).trim().toLowerCase(),
        salonName: String(arr[2] || arr[1]),
        bookingCode: String(arr[3]),
        customerEmail: String(arr[4] || '').trim().toLowerCase(),
        customerName: String(arr[5] || 'Customer').trim(),
        customerPhone: String(arr[6] || '').trim(),
        customerLocation: String(arr[7] || '').trim(),
        serviceIds: [],
        serviceName: String(arr[8] || 'Salon Service'),
        durationText: String(arr[9] || '30 mins'),
        price: Number(arr[10]) || 0,
        stylistName: String(arr[11] || 'Any Available Stylist'),
        date: String(arr[12] || todayIsoDate()),
        slotKey: String(arr[13] || ''),
        slotTime: String(arr[14] || 'Confirmed Slot'),
        mode: arr[15] === 'walkin' ? 'walkin' : 'scheduled',
        paymentMode: String(arr[16] || 'Pay at Salon Desk'),
        desk: String(arr[17] || 'Cross-Device Sync'),
        status: String(arr[18] || 'confirmed'),
        createdAt: String(arr[19] || new Date().toISOString()),
        paymentStatus: String(arr[20] || 'pay_at_salon'),
        paymentRef: String(arr[21] || ''),
        paymentQrId: String(arr[22] || ''),
        importedCrossDevice: true,
      };
    } catch (_) {
      return null;
    }
  }

  function updateBookingPayment(bookingId, patch) {
    const list = readBookingsList();
    let updated = null;
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === bookingId) {
        list[i] = {
          ...list[i],
          paymentStatus: patch.paymentStatus || list[i].paymentStatus || 'paid_reported',
          paymentRef: patch.paymentRef !== undefined ? String(patch.paymentRef).trim() : list[i].paymentRef || '',
          updatedAt: new Date().toISOString(),
        };
        updated = list[i];
        break;
      }
    }
    if (!updated) return null;
    writeBookingsList(list);
    appendAuditLog('BOOKING_PAYMENT_UPDATED', `${updated.bookingCode} -> ${updated.paymentStatus}`, 'payment', {
      salonSlug: updated.salonSlug,
      paymentRef: updated.paymentRef,
    });
    emitSync('BOOKINGS_UPDATED', { salonSlug: updated.salonSlug, bookingId });
    return updated;
  }

  function buildBookingPaymentUri(booking, salon) {
    if (!booking) return { hasMerchantUpi: false, qrPayload: '', upiLink: '' };
    const upiId = String((salon && salon.upiId) || '').trim();
    const amount = Number(booking.price || 0).toFixed(2);
    const note = `${booking.bookingCode} ${booking.serviceName || 'Salon Booking'}`.slice(0, 50);
    if (upiId && upiId.includes('@')) {
      const upiLink =
        `upi://pay?pa=${encodeURIComponent(upiId)}` +
        `&pn=${encodeURIComponent((salon && salon.name) || booking.salonName || 'SalonBridge')}` +
        `&am=${encodeURIComponent(amount)}` +
        `&cu=INR` +
        `&tr=${encodeURIComponent(booking.bookingCode)}` +
        `&tn=${encodeURIComponent(note)}`;
      return { hasMerchantUpi: true, qrPayload: upiLink, upiLink };
    }
    const fallbackPayload = `SALONBRIDGE_PAY|${booking.bookingCode}|${booking.salonSlug}|INR|${amount}|${booking.paymentQrId || ''}`;
    return { hasMerchantUpi: false, qrPayload: fallbackPayload, upiLink: '' };
  }

  function importBookingToken(rawOrUrl) {
    const decoded = decodeBookingTransfer(rawOrUrl);
    if (!decoded) {
      throw new Error('Invalid booking sync link or token. Please paste the full booking sync link from the customer confirmation screen.');
    }
    const targetSalon = getSalonBySlug(decoded.salonSlug);
    if (!targetSalon) {
      throw new Error(`This booking is for "${decoded.salonName}" (${decoded.salonSlug}), which is not registered in this browser yet.`);
    }
    const list = readBookingsList();
    const existing = list.find(
      (b) =>
        String(b.bookingCode || '').toUpperCase() === decoded.bookingCode.toUpperCase() &&
        String(b.salonSlug || '').toLowerCase() === decoded.salonSlug,
    );
    if (existing) {
      return { imported: false, alreadyExisted: true, booking: existing };
    }
    list.unshift(decoded);
    writeBookingsList(list);
    appendAuditLog('BOOKING_IMPORTED', `${targetSalon.name} (${decoded.bookingCode})`, decoded.customerEmail || decoded.customerPhone || 'sync', {
      salonSlug: decoded.salonSlug,
      slotTime: decoded.slotTime,
      price: decoded.price,
    });
    emitSync('BOOKINGS_UPDATED', { salonSlug: decoded.salonSlug, bookingId: decoded.id });
    return { imported: true, alreadyExisted: false, booking: decoded };
  }

  function resolveSalonBaseUrl() {
    if (typeof window !== 'undefined' && window.location) {
      try {
        return new URL('../salon/', window.location.href).href.split('?')[0].split('#')[0];
      } catch (_) {}
    }
    return 'https://amitmohite078-bot.github.io/id1/salon/';
  }

  function buildSalonSyncUrl(tokenOrBooking, customBaseUrl) {
    const token = typeof tokenOrBooking === 'string' ? tokenOrBooking : encodeBookingTransfer(tokenOrBooking);
    if (!token) return '';
    const base = customBaseUrl || resolveSalonBaseUrl();
    return `${base}?import_booking=${encodeURIComponent(token)}`;
  }

  return {
    KEYS,
    purgeLegacyDemoData,
    subscribeSync,
    emitSync,
    todayIsoDate,
    minutesTo12h,
    minutesTo24h,
    parseTimeToMinutes,

    // Salon
    registerSalon,
    loginSalon,
    logoutSalon,
    getActiveSalon,
    getSalonBySlug,
    listSalons,
    updateSalonProfile,
    setSalonStatus,
    deleteSalon,
    incrementQrScan,

    // Stylists
    saveStylists,
    addStylist,
    updateStylist,
    deleteStylist,

    // Menu / Services
    saveServices,
    addService,
    addBulkServices,
    updateService,
    deleteService,
    adjustAllPrices,

    // Slots
    updateSlotConfig,
    toggleBlockedSlot,
    computeSalonSlots,

    // Bookings / Orders
    createBooking,
    listAllBookings,
    listBookingsForSalon,
    listBookingsForCustomer,
    getOtherSalonsBookingSummary,
    updateBookingStatus,
    updateBookingPayment,
    buildBookingPaymentUri,
    encodeBookingTransfer,
    decodeBookingTransfer,
    importBookingToken,
    buildSalonSyncUrl,

    // Customer
    registerOrLoginCustomer,
    loginCustomerByEmail,
    getActiveCustomer,
    updateCustomerLocation,
    logoutCustomer,
    listCustomers,
    findNearbySalons,

    // QR Codec
    encodeQrSnapshot,
    decodeQrSnapshot,
    importQrSalonIfNeeded,
    buildCustomerQrUrl,

    // Location Detection
    detectCurrentLocation,

    // Audit / Stats
    getAuditLogs,
    appendAuditLog,
  };
});
