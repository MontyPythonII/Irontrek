import React from 'react';
import { DatePickerModal, en, registerTranslation } from 'react-native-paper-dates';
import { LocalDate } from '../../domain/model/LocalDate';

registerTranslation('en', en);

export function toJsDate(date : LocalDate) : Date
{
    return new Date(date.year, date.month - 1, date.day);
}

export function fromJsDate(date : Date) : LocalDate
{
    return LocalDate.of(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

interface DatePickerDialogProps
{
    initial : LocalDate;
    onConfirm : (date : LocalDate) => void;
    onDismiss : () => void;
    label? : string;
}

/*
 * DatePickerDialog
 * Material calendar for picking one day, translated between the picker's local-midnight Date values and LocalDate.
 */
export function DatePickerDialog({ initial, onConfirm, onDismiss, label = 'Select date' } : DatePickerDialogProps) : React.JSX.Element
{
    return (
        <DatePickerModal
            locale="en"
            mode="single"
            visible
            date={toJsDate(initial)}
            label={label}
            saveLabel="OK"
            onDismiss={onDismiss}
            onConfirm={({ date }) =>
            {
                if (date != null)
                {
                    onConfirm(fromJsDate(date));
                }
                else
                {
                    onDismiss();
                }
            }}
        />
    );
}
