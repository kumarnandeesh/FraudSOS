import mongoose from 'mongoose';

/**
 * Connect to MongoDB Atlas using Mongoose.
 *
 * @param {string} uri
 * @returns {Promise<typeof mongoose>}
 */
export async function connectDatabase(uri) {
  mongoose.set('strictQuery', true);
  return mongoose.connect(uri, {
    serverSelectionTimeoutMS: 10000,
  });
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
