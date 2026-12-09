import { Icon, Input } from '@chakra-ui/react';
import { LuSearch } from 'react-icons/lu';
import { TypeaheadInput } from '../typeahead/typeahead_input.tsx';
import { TypeaheadLoadingIndicator } from '../typeahead/typeahead_loading_indicator.tsx';

interface CommandSearchInputProps {
  value: string;
  onChange: (value: string) => void;
  onKeyDown: (event: React.KeyboardEvent) => void;
  listboxId: string;
  activeDescendantId: string | undefined;
  placeholder?: string;
  /** Show the trailing loading spinner while async providers are in flight. */
  isSearching?: boolean;
}

/** Auto-focused search input for the command modal, on the shared input shell. */
export function CommandSearchInput({
  value,
  onChange,
  onKeyDown,
  listboxId,
  activeDescendantId,
  placeholder = 'Type a command or search…',
  isSearching = false,
}: CommandSearchInputProps) {
  return (
    <TypeaheadInput
      size="xl"
      startElement={
        <Icon size="sm" color="fg.muted">
          <LuSearch />
        </Icon>
      }
      endElement={<TypeaheadLoadingIndicator visible={isSearching} />}
    >
      <Input
        autoFocus
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        variant="flushed"
        border="none"
        flex={1}
        height="full"
        paddingX="none"
        role="combobox"
        aria-autocomplete="list"
        aria-controls={listboxId}
        aria-activedescendant={activeDescendantId}
        aria-expanded
      />
    </TypeaheadInput>
  );
}
