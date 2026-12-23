import { StyleSheet, Text, TextInput, View } from 'react-native';

import { maskDateInput } from '@/core/finance/date-input';
import { palette, radius } from '@/constants/Colors';

type Props = {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  colors: typeof palette.light;
  placeholder?: string;
  editable?: boolean;
  /** Shown under the field, such as the API date for reference. */
  hint?: string;
};

/**
 * Date input that always shows `dd/mm/aaaa` while typing.
 *
 * The parent keeps the masked text and converts it with `brDateToIso` before
 * calling the API, so the ISO shape never reaches the user's eyes.
 */
export function DateField({ label, value, onChangeText, colors, placeholder, editable = true, hint }: Props) {
  return (
    <View style={s.field}>
      <Text style={[s.label, { color: colors.textMuted }]}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={text => onChangeText(maskDateInput(text))}
        placeholder={placeholder ?? 'dd/mm/aaaa'}
        placeholderTextColor={colors.textMuted}
        keyboardType="number-pad"
        inputMode="numeric"
        maxLength={10}
        editable={editable}
        accessibilityLabel={`${label}, formato dia/mês/ano`}
        autoCorrect={false}
        style={[s.input, { color: colors.text, borderColor: colors.borderStrong, backgroundColor: colors.surface, opacity: editable ? 1 : 0.6 }]}
      />
      {!!hint && <Text style={[s.hint, { color: colors.textMuted }]}>{hint}</Text>}
    </View>
  );
}

const s = StyleSheet.create({
  field: { gap: 6 },
  label: { fontFamily: 'Inter_700Bold', fontSize: 13 },
  input: { minHeight: 48, borderWidth: 1, borderRadius: radius.control, paddingHorizontal: 12, fontFamily: 'Inter_400Regular', fontSize: 15 },
  hint: { fontFamily: 'Inter_400Regular', fontSize: 12 },
});
