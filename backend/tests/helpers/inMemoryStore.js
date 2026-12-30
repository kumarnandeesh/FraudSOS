import mongoose from 'mongoose';
import { User } from '../../src/models/User.js';
import { Session } from '../../src/models/Session.js';
import { Message } from '../../src/models/Message.js';
import { Complaint } from '../../src/models/Complaint.js';

function clone(obj) {
  return structuredClone(obj);
}

function makeQuery(itemsPromise) {
  const state = { sortSpec: null, skipVal: 0, limitVal: null };
  const q = {
    sort(spec) {
      state.sortSpec = spec;
      return q;
    },
    skip(n) {
      state.skipVal = n;
      return q;
    },
    limit(n) {
      state.limitVal = n;
      return q;
    },
    lean() {
      return q;
    },
    async exec() {
      let items = [...(await itemsPromise())];
      if (state.sortSpec) {
        const [[field, dir]] = Object.entries(state.sortSpec);
        items.sort((a, b) => {
          const av = a[field] ? new Date(a[field]).getTime() : 0;
          const bv = b[field] ? new Date(b[field]).getTime() : 0;
          return dir >= 0 ? av - bv : bv - av;
        });
      }
      if (state.skipVal) {
        items = items.slice(state.skipVal);
      }
      if (state.limitVal !== null) {
        items = items.slice(0, state.limitVal);
      }
      return items.map((i) => (typeof i.toObject === 'function' ? i.toObject() : clone(i)));
    },
    then(resolve, reject) {
      return q.exec().then(resolve, reject);
    },
  };
  return q;
}

function matchesFilter(doc, filter = {}) {
  return Object.entries(filter).every(([k, v]) => String(doc[k]) === String(v));
}

/**
 * Install in-memory Mongoose model stubs so unit/integration tests run
 * without a live MongoDB Atlas connection.
 */
export function installInMemoryModels(t) {
  const users = new Map();
  const sessions = new Map();
  const messages = [];
  const complaints = [];

  function wrapDoc(storeObj, onSave) {
    return Object.assign(storeObj, {
      toObject() {
        const plain = {};
        for (const [k, v] of Object.entries(this)) {
          if (typeof v !== 'function') plain[k] = clone(v);
        }
        return plain;
      },
      async save() {
        this.updatedAt = new Date();
        if (onSave) onSave(this);
        return this;
      },
    });
  }

  t.mock.method(User, 'findByIdAndUpdate', async (id, update) => {
    let doc = users.get(id);
    if (!doc) {
      doc = wrapDoc({
        _id: id,
        name: null,
        preferredLanguage: null,
        state: null,
        email: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...(update.$setOnInsert || {}),
      });
      users.set(id, doc);
    }
    if (update.$set) {
      Object.assign(doc, update.$set);
      doc.updatedAt = new Date();
    }
    return doc;
  });

  t.mock.method(User, 'findById', (id) => ({
    lean: async () => (users.has(id) ? users.get(id).toObject() : null),
  }));
  t.mock.method(User, 'exists', async ({ _id }) => (users.has(_id) ? { _id } : null));
  t.mock.method(User, 'find', () => makeQuery(async () => Array.from(users.values())));
  t.mock.method(User, 'countDocuments', async () => users.size);

  t.mock.method(Session, 'findOne', (filter) => {
    const found = Array.from(sessions.values()).find((s) => matchesFilter(s, filter)) || null;
    const q = {
      lean: async () => (found ? found.toObject() : null),
      then: (res, rej) => Promise.resolve(found).then(res, rej),
    };
    return q;
  });
  t.mock.method(Session, 'create', async (data) => {
    const doc = wrapDoc({
      currentState: 'LANGUAGE_SELECTION',
      activeComplaintId: null,
      pendingContext: null,
      version: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    });
    sessions.set(doc.userPhone, doc);
    return doc;
  });
  t.mock.method(Session, 'findOneAndUpdate', async (filter, update) => {
    const found = Array.from(sessions.values()).find((s) => matchesFilter(s, filter));
    if (!found) return null;
    if (update.$set) Object.assign(found, update.$set);
    if (update.$inc) {
      for (const [k, v] of Object.entries(update.$inc)) {
        found[k] = (found[k] || 0) + v;
      }
    }
    found.updatedAt = new Date();
    return found;
  });

  t.mock.method(Message, 'findOne', (filter) => {
    let sortSpec = null;
    const findDoc = () => {
      const list = messages.filter((m) => matchesFilter(m, filter));
      if (sortSpec) {
        const entries = Object.entries(sortSpec);
        list.sort((a, b) => {
          for (const [field, dir] of entries) {
            if (field === '_id') {
              const cmp = String(a._id).localeCompare(String(b._id));
              if (cmp !== 0) return dir >= 0 ? cmp : -cmp;
              continue;
            }
            const av = a[field] ? new Date(a[field]).getTime() : 0;
            const bv = b[field] ? new Date(b[field]).getTime() : 0;
            if (av !== bv) return dir >= 0 ? av - bv : bv - av;
          }
          return 0;
        });
      }
      return list[0] || null;
    };
    const q = {
      sort(spec) {
        sortSpec = spec;
        return q;
      },
      lean: async () => {
        const found = findDoc();
        return found ? found.toObject() : null;
      },
      then: (res, rej) => Promise.resolve(findDoc()).then(res, rej),
    };
    return q;
  });
  t.mock.method(Message, 'create', async (data) => {
    const doc = wrapDoc({
      _id: new mongoose.Types.ObjectId(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    });
    messages.push(doc);
    return doc;
  });
  t.mock.method(Message, 'find', (filter = {}) =>
    makeQuery(async () => messages.filter((m) => matchesFilter(m, filter)))
  );
  t.mock.method(Message, 'countDocuments', async (filter = {}) =>
    messages.filter((m) => matchesFilter(m, filter)).length
  );

  t.mock.method(Complaint, 'create', async (data) => {
    const doc = wrapDoc({
      _id: new mongoose.Types.ObjectId(),
      category: null,
      incidentDescription: null,
      victimDetails: { name: null, state: null, email: null },
      transaction: {
        amountPaise: null,
        currency: null,
        direction: null,
        paymentMethod: null,
        bankName: null,
        accountLastFour: null,
        transactionId: null,
        utrNumber: null,
        receiverUpiId: null,
        receiverName: null,
        receiverBank: null,
        transactionDateTime: null,
        timezone: null,
        provenance: null,
        extractionConfidence: null,
      },
      missingFields: [],
      conflicts: [],
      evidence: [],
      uncertainFields: [],
      unknownFields: [],
      status: 'DRAFT',
      consentAt: null,
      confirmedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    });
    complaints.push(doc);
    return doc;
  });
  t.mock.method(Complaint, 'findOne', (filter) => {
    const found = complaints.find((c) => matchesFilter(c, filter)) || null;
    return {
      lean: async () => (found ? found.toObject() : null),
      then: (res, rej) => Promise.resolve(found).then(res, rej),
    };
  });
  t.mock.method(Complaint, 'findById', (id) => {
    const found = complaints.find((c) => String(c._id) === String(id)) || null;
    return {
      lean: async () => (found ? found.toObject() : null),
      then: (res, rej) => Promise.resolve(found).then(res, rej),
    };
  });
  t.mock.method(Complaint, 'find', (filter = {}) =>
    makeQuery(async () => complaints.filter((c) => matchesFilter(c, filter)))
  );
  t.mock.method(Complaint, 'countDocuments', async (filter = {}) =>
    complaints.filter((c) => matchesFilter(c, filter)).length
  );

  return { users, sessions, messages, complaints };
}
