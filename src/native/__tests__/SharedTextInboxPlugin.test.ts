// The config plugin is CommonJS, like every file in plugins/.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require('../../../plugins/withSharedTextInbox') as { addNewIntentOverride : (source : string) => string };

const OFFER_CALL = 'io.github.montypythonii.irontrek.nativemodule.SharedTextInbox.offer(intent)';

const MAIN_ACTIVITY = `package io.github.montypythonii.irontrek.rn

import com.facebook.react.ReactActivity

class MainActivity : ReactActivity() {
  override fun getMainComponentName(): String = "main"

  override fun invokeDefaultOnBackPressed() {
      super.invokeDefaultOnBackPressed()
  }
}
`;

// N1: the override is what lets a share reach the app while React Native is still loading.
describe('withSharedTextInbox', () =>
{
    it('adds an onNewIntent override inside the activity class', () =>
    {
        const patched = plugin.addNewIntentOverride(MAIN_ACTIVITY);
        expect(patched).toContain('override fun onNewIntent(intent: android.content.Intent)');
        expect(patched).toContain('super.onNewIntent(intent)');
        expect(patched).toContain(OFFER_CALL);
        expect(patched.indexOf(OFFER_CALL)).toBeGreaterThan(patched.indexOf('invokeDefaultOnBackPressed'));
        expect(patched.trimEnd().endsWith('}')).toBe(true);
        expect(patched.split('{').length).toBe(patched.split('}').length);
    });

    it('changes nothing when it has already been applied', () =>
    {
        const once = plugin.addNewIntentOverride(MAIN_ACTIVITY);
        expect(plugin.addNewIntentOverride(once)).toBe(once);
    });

    it('refuses to add a second override next to one it did not write', () =>
    {
        const custom = MAIN_ACTIVITY.replace('override fun getMainComponentName', 'override fun onNewIntent(intent: android.content.Intent) {}\n\n  override fun getMainComponentName');
        expect(() => plugin.addNewIntentOverride(custom)).toThrow(/already overrides onNewIntent/);
    });
});
