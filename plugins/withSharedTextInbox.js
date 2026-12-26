/*
 * withSharedTextInbox
 * Config plugin that makes MainActivity report every new intent to the native module's SharedTextInbox. The activity is singleTask, so a code shared into an existing task arrives through onNewIntent. React Native and Expo drop that call while their context is still loading, which is what happens when Android recreates the task after reclaiming the process: the share opened the app and nothing was imported. The generated android/ folder is never edited by hand, so the override is added here.
 */
const { withMainActivity } = require('expo/config-plugins');

const INBOX = 'io.github.montypythonii.irontrek.nativemodule.SharedTextInbox';
const OFFER_CALL = `${INBOX}.offer(intent)`;

// Fully qualified names keep the change to one block, with no imports to merge.
const NEW_INTENT_OVERRIDE = `
  /**
   * Hands every new intent to the shared-text inbox, including the ones React Native drops
   * because its context is not ready yet. Added by plugins/withSharedTextInbox.js.
   */
  override fun onNewIntent(intent: android.content.Intent) {
    super.onNewIntent(intent)
    ${OFFER_CALL}
  }
`;

// Inserts the override before the closing brace of the activity class. Applying it twice changes nothing.
function addNewIntentOverride(source)
{
    if (source.includes(OFFER_CALL))
    {
        return source;
    }
    if (/override\s+fun\s+onNewIntent\s*\(/.test(source))
    {
        throw new Error(`withSharedTextInbox: MainActivity already overrides onNewIntent. Add "${OFFER_CALL}" to it and remove this plugin's insertion.`);
    }
    const classEnd = source.lastIndexOf('}');
    if (classEnd < 0)
    {
        throw new Error('withSharedTextInbox: could not find the end of the MainActivity class.');
    }
    return `${source.slice(0, classEnd).trimEnd()}\n${NEW_INTENT_OVERRIDE}${source.slice(classEnd)}`;
}

function withSharedTextInbox(config)
{
    return withMainActivity(config, (activityConfig) =>
    {
        if (activityConfig.modResults.language !== 'kt')
        {
            throw new Error('withSharedTextInbox: MainActivity must be Kotlin.');
        }
        activityConfig.modResults.contents = addNewIntentOverride(activityConfig.modResults.contents);
        return activityConfig;
    });
}

module.exports = withSharedTextInbox;
module.exports.addNewIntentOverride = addNewIntentOverride;
