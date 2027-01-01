package BarServer::Maps;
# The map files in the maps folder and the names the game knows them by.

use v5.34;
use warnings;
use feature 'signatures';
no warnings 'experimental::signatures';

use Digest::MD5;
use File::Spec::Functions qw(catfile devnull);
use JSON::PP;

# Options: folder, seven_zip, maps_file (for the GeneratedMaps plugin).
sub new($class, %options) { return bless { %options, known => {} }, $class }

sub read_map_info($self, $archive) {
    # The 7-Zip that comes with SPADS crashes with other languages.
    local $ENV{LC_ALL} = 'C';
    open my $errors, '>&', \*STDERR or die "cannot keep the error output: $!\n";
    open STDERR, '>', devnull;
    my $is_open = open my $pipe, '-|', $self->{seven_zip}, 'x', '-so', $archive, 'mapinfo.lua';
    my $info = $is_open ? do { local $/ = undef; <$pipe> } : undef;
    close $pipe if $is_open;
    open STDERR, '>&', $errors or die "cannot restore the error output: $!\n";
    return $info // '';
}

# Joins "name" and "version" like the engine does (rts/System/FileSystem/ArchiveScanner.cpp). Returns
# undef for anything that is not a map.
sub read_map_name($info) {
    my $name = read_lua_string($info, 'name') // return undef;
    my $version = read_lua_string($info, 'version') // '';
    return length $version && index($name, $version) < 0 ? "$name $version" : $name;
}

sub read_lua_string($lua, $key) {
    return undef unless $lua =~ /(?<![\w.])$key\s*=\s*(["'])((?:\\.|(?!\1)[^\\])*)\1/si;
    return $2 =~ s/\\(.)/$1/gsr;
}

# Maps from the generator (src/format/mapinfo.ts) hold a box per team: "left top right bottom;...".
sub read_start_boxes($info) {
    return [grep { /^\d+( \d+){3}$/ } split /;/, read_lua_string($info, 'startBoxes') // ''];
}

# All maps: name, file, size, md5 and start boxes. Files are only read again after they change.
sub list($self) {
    opendir my $folder, $self->{folder} or die "cannot read $self->{folder}: $!\n";
    my %known;
    for my $file (sort grep { /\.sd[7z]$/i } readdir $folder) {
        my $path = catfile($self->{folder}, $file);
        my ($size, $modified) = (stat $path)[7, 9];
        next unless $size;
        my $stamp = "$size/$modified";
        my $map = $self->{known}{$file};
        $known{$file} = $map && $map->{stamp} eq $stamp ? $map : $self->describe($file, $path, $size, $stamp);
    }
    $self->{known} = \%known;
    return [grep { defined $_->{name} } map { $known{$_} } sort keys %known];
}

sub describe($self, $file, $path, $size, $stamp) {
    open my $handle, '<:raw', $path or die "cannot read $path: $!\n";
    my $info = $self->read_map_info($path);
    return {
        file => $file, path => $path, size => $size, stamp => $stamp,
        name => read_map_name($info), boxes => read_start_boxes($info), md5 => Digest::MD5->new->addfile($handle)->hexdigest,
    };
}

# The map that the room shows next, as {name, number}. The number tells choosing a map again from before.
sub chosen($self) { return $self->{chosen} //= eval { decode_json(read_file($self->{maps_file}))->{chosen} } }

sub choose($self, $name) {
    my $map = $self->find_by_name($name) // die "there is no such map\n";
    my $last = $self->chosen;
    $self->{chosen} = { name => $map->{name}, number => ($last ? $last->{number} : 0) + 1 };
    $self->publish;
    return;
}

# Tells the GeneratedMaps plugin what is in the maps and which one was chosen.
sub publish($self) {
    my %boxes = map { $_->{boxes}->@* ? ($_->{name} => $_->{boxes}) : () } $self->list->@*;
    my $text = JSON::PP->new->utf8->canonical->encode({ boxes => \%boxes, chosen => $self->chosen });
    return if $text eq ($self->{published} // '');
    my $file = $self->{maps_file};
    open my $handle, '>:raw', "$file.new" or die "cannot write $file: $!\n";
    print {$handle} $text;
    close $handle or die "cannot write $file: $!\n";
    rename "$file.new", $file or die "cannot write $file: $!\n";
    $self->{published} = $text;
    return;
}

sub read_file($file) {
    open my $handle, '<:raw', $file or return '';
    local $/ = undef;
    return <$handle>;
}

sub find_by_name($self, $name) {
    my ($map) = grep { lc $_->{name} eq lc $name } $self->list->@*;
    return $map;
}

sub find_by_file($self, $file) {
    my ($map) = grep { $_->{file} eq $file } $self->list->@*;
    return $map;
}

# Takes over an uploaded file and chooses it. Returns the map, or dies with the reason why not.
sub add($self, $upload, $file) {
    die "the file name must end in .sd7 and use only letters, digits, spaces, _, - and .\n"
        unless $file =~ /^[A-Za-z0-9_][A-Za-z0-9_ .\-]{0,120}\.sd7$/;
    my $name = read_map_name($self->read_map_info($upload)) // die "this is not a map for Beyond All Reason\n";
    die "there is already a map called \"$name\"\n" if $self->find_by_name($name);
    my $path = catfile($self->{folder}, $file);
    die "there is already a file called $file\n" if -e $path;
    rename $upload, $path or die "cannot store the map: $!\n";
    chmod 0644, $path;
    $self->choose($name);
    return $self->find_by_file($file);
}

1;
