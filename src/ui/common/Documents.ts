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

// Writes text to a file the user chooses. Android uses the system "create document" picker through the native module; elsewhere the file is staged in the cache and handed to the share sheet, whose "Save to Files" is the closest equivalent. Resolves false when the user cancelled.
export async function saveTextDocument(fileName : string, mimeType : string, content : string) : Promise<boolean>
{
    if (Platform.OS === 'android' && IronTrekNative != null)
    {
        return IronTrekNative.saveDocument(fileName, mimeType, content);
    }
    const file = new File(Paths.cache, fileName);
    file.write(content);
    await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: fileName });
    return true;
}
