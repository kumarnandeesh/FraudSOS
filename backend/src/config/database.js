import mongoose from 'mongoose';
import { User } from '../models/User.js';
import { Session } from '../models/Session.js';
import { Message } from '../models/Message.js';
import { Complaint } from '../models/Complaint.js';

let listenersAttached = false;

/**
 * Determine whether a MongoDB connection URI already includes a database name.
 * @param {string} uri
 * @returns {boolean}
 */
function hasDatabaseNameInUri(uri) {
  try {
    const withoutQuery = uri.split('?')[0];
    const schemeIdx = withoutQuery.indexOf('://');
    if (schemeIdx === -1) return false;
    const afterHost = withoutQuery.slice(schemeIdx + 3);
    const slashIdx = afterHost.indexOf('/');
    return slashIdx !== -1 && afterHost.slice(slashIdx + 1).trim().length > 0;
  } catch {
    return false;
  }
}

/**
 * Connect to MongoDB Atlas using Mongoose.
 * Defaults to the "fraudsos" database if the URI omits a database path.
 *
 * @param {string} uri
 * @param {string} [defaultDbName='fraudsos']
 * @returns {Promise<typeof mongoose>}
 */
export async function connectDatabase(uri, defaultDbName = 'fraudsos') {
  mongoose.set('strictQuery', true);

  if (!listenersAttached) {
    listenersAttached = true;
    mongoose.connection.on('error', (err) => {
      console.error(`[MongoDB] Connection error: ${err.message}`);
    });
    mongoose.connection.on('disconnected', () => {
      console.warn('[MongoDB] Disconnected from database.');
    });
  }

  const options = {
    serverSelectionTimeoutMS: 10000,
  };

  if (!hasDatabaseNameInUri(uri)) {
    options.dbName = defaultDbName;
  }

  await mongoose.connect(uri, options);
  console.log(
    `[MongoDB] Connected (host: ${mongoose.connection.host}, db: ${mongoose.connection.name}).`
  );

  return mongoose;
}

/**
 * Ensure all collections and indexes exist in MongoDB immediately on startup.
 */
export async function ensureCollectionsAndIndexes() {
  const models = [User, Session, Message, Complaint];
  for (const model of models) {
    await model.createCollection().catch(() => {
      // Collection may already exist
    });
    await model.init();
  }
  console.log(
    `[MongoDB] Verified collections & indexes: ${models.map((m) => m.collection.name).join(', ')}`
  );
}

/**
 * Gracefully close the MongoDB connection.
 *
 * @returns {Promise<void>}
 */
export async function disconnectDatabase() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

/**
 * Return true when Mongoose has an active connected state.
 *
 * @returns {boolean}
 */
export function isDatabaseReady() {
  return mongoose.connection.readyState === 1;
}
