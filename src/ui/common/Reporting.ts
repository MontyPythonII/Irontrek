/*
 * Reporting
 * Runs a user-triggered action that nothing awaits and tells the user when it fails. Without it a rejected promise closes its dialog, leaves an unhandled rejection, and shows nothing on screen.
 */
export function reportFailure(action : Promise<unknown>, show : (message : string) => void, message : string) : void
{
    action.catch((error : unknown) =>
    {
        console.warn(message, error);
        show(message);
    });
}
