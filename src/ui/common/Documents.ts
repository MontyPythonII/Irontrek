import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import { IronTrekNative } from '../../native/IronTrekNative';

export const TEXT_DOCUMENT_TYPES : readonly string[] = ['application/json', 'text/plain', 'application/octet-stream'];

// Lets the user pick a document and returns its text, or null when the picker was cancelled.
export async function pickTextDocument(types : readonly string[] = TEXT_DOCUMENT_TYPES) : Promise<string | null>
{
    const result = await DocumentPicker.getDocumentAsync({ type: [...types], copyToCacheDirectory: true });
    const asset = result.canceled ? null : result.assets[0];
    if (asset == null)
    {
        return null;
    }
    return new File(asset.uri).text();
}

// What became of a document handed to saveTextDocument. "shared" means it went to the share sheet, which does not report whether the user saved it anywhere or backed out.
export type SaveOutcome = 'saved' | 'shared' | 'cancelled';

// Writes text to a file the user chooses. Android uses the system "create document" picker through the native module; elsewhere the file is staged in the cache and handed to the share sheet, whose "Save to Files" is the closest equivalent.
export async function saveTextDocument(fileName : string, mimeType : string, content : string) : Promise<SaveOutcome>
{
    if (Platform.OS === 'android' && IronTrekNative != null)
    {
        return (await IronTrekNative.saveDocument(fileName, mimeType, content)) ? 'saved' : 'cancelled';
    }
    const file = new File(Paths.cache, fileName);
    file.write(content);
    await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: fileName });
    return 'shared';
}
