/** The two Model statics this needs, whatever the model's document type. */
export type IndexedModel = {
  init: () => Promise<unknown>;
  createIndexes: () => Promise<void>;
};

const rebuilt = new WeakMap<IndexedModel, Promise<void>>();

/**
 * Resolves once the model's collection and schema indexes exist.
 *
 * Model.init() keeps its first promise for the life of the connection, a
 * rejected one included, so one failed index build would refuse every later
 * write. After a rejection this builds the indexes again with the public
 * createIndexes(), and remembers only a build that succeeded:
 * https://mongoosejs.com/docs/api/model.html#Model.init()
 * https://mongoosejs.com/docs/api/model.html#Model.createIndexes()
 */
export const ensureModelIndexes = async (model: IndexedModel): Promise<void> => {
  try {
    await model.init();
    return;
  } catch {
    // The cached init failure may be stale; the build below says whether it still is.
  }
  let build = rebuilt.get(model);
  if (!build) {
    build = model.createIndexes();
    rebuilt.set(model, build);
    build.catch(() => rebuilt.delete(model));
  }
  await build;
};
