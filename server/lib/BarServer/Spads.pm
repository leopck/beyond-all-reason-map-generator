package BarServer::Spads;
# Installs and starts SPADS (https://github.com/Yaribz/SPADS), which runs the lobby, the room and the
# games. Its own installer and updates do the work; this only answers the questions.

use v5.34;
use warnings;
use feature 'signatures';
no warnings 'experimental::signatures';

use Archive::Tar;
use File::Copy 'copy';
use File::Path 'make_path';
use File::Spec::Functions qw(catdir catfile);
use HTTP::Tiny;
use JSON::PP;
use IO::Socket::INET;
use BarServer::Settings qw(LOBBY_PORT create_key);

use constant {
    INSTALLER_URL => 'http://planetspads.free.fr/spads/installer/spadsInstaller.tar',
    # The installer updates itself and then wants to be started again.
    MAX_INSTALLER_RUNS => 5,
    # A published map, which every player can download.
    STARTER_MAP => 'Comet Catcher Remake 1.8',
    IS_WINDOWS => $^O eq 'MSWin32',
};

# Options: root (folder for the server's files), plugins (folder with the SPADS plugins to install).
sub new($class, %options) {
    return bless { %options, folder => catdir($options{root}, 'spads') }, $class;
}

sub data_folder($self) { return catdir($self->{folder}, 'var', 'spring', 'data') }

# How the maps get from this program to the GeneratedMaps plugin.
sub maps_file($self) { return catfile($self->{folder}, 'var', 'generated-maps.json') }

# SPADS brings its own 7-Zip.
sub seven_zip($self) { return catfile($self->{folder}, IS_WINDOWS ? '7za.exe' : '7za') }

sub is_installed($self) { return -f catfile($self->{folder}, 'spadsInstaller.lastRun') }

sub install($self, $settings) {
    make_path($self->{folder});
    $self->unpack_installer;
    $self->write_answers($settings);
    for (1 .. MAX_INSTALLER_RUNS) {
        $self->run_in_folder($^X, 'spadsInstaller.pl');
        return if $self->is_installed;
    }
    die "SPADS could not be installed; the messages above say why\n";
}

# SPADS brings a few old maps, because it needs at least one. BAR does not know them, so this puts a
# published one in their place.
sub replace_bundled_maps($self, $search_url) {
    my $web = HTTP::Tiny->new(timeout => 30);
    my $answer = $web->get("$search_url?" . $web->www_form_urlencode({ category => 'map', springname => STARTER_MAP }));
    my ($map) = $answer->{success} ? decode_json($answer->{content})->@* : ();
    my $target = $map ? catfile($self->{root}, 'maps', $map->{filename} =~ s{.*[/\\]}{}r) : undef;
    unless ($target && $web->mirror($map->{mirrors}[0], $target)->{success}) {
        warn "The first map cannot be downloaded. Add a map of your own before you invite anyone.\n";
        return;
    }
    my $folder = catdir($self->data_folder, 'maps');
    opendir my $bundled, $folder or die "cannot read $folder: $!\n";
    unlink map { catfile($folder, $_) } grep { /\.sd[7z]$/i } readdir $bundled;
    return;
}

sub unpack_installer($self) {
    my $archive = catfile($self->{folder}, 'spadsInstaller.tar');
    my $response = HTTP::Tiny->new(timeout => 30)->mirror(INSTALLER_URL, $archive);
    die "SPADS cannot be downloaded ($response->{status} $response->{reason})\n" unless $response->{success};
    my $tar = Archive::Tar->new($archive) or die "the SPADS installer is damaged\n";
    $tar->extract_file($_->full_path, catfile($self->{folder}, $_->name)) for grep { $_->is_file } $tar->get_files;
    return;
}

# The answers to the installer's questions, as in its BarLanServer template but without BAR's 15 GB of maps.
# The engine version "bar" follows BAR's launcher, like the settings that the players get.
sub write_answers($self, $settings) {
    # Only SPADS itself may log in with the account that runs the room.
    my $bot_password = create_key();
    my $data_folders = join IS_WINDOWS ? ';' : ':', $self->data_folder, $self->{root};
    open my $handle, '>', catfile($self->{folder}, 'spadsInstaller.auto') or die "cannot write the SPADS answers: $!\n";
    print {$handle} <<"END";
release:unstable
etcDir:
varDir:
logDir:
springBinariesType:recoil
autoManagedSpringVersion:bar
mapModDataDir:new
downloadedGameShortName:
autoDownloadMaps:minimal
springServerType:
modName:~Beyond\\ All\\ Reason\\ test\\-\\d+\\-[\\da-f]+
lobbyLogin:SPADS
lobbyPassword:$bot_password
owner:$settings->{owner}
autoInstallPlugins:LanServer;BarChobby;BarAutoUpdate

{spads.conf}
autoLoadPlugins:LanServer;BarChobby;BarAutoUpdate;FriendsOnly;GeneratedMaps
springDataDir:$data_folders
restoreDefaultPresetDelay:0

[default]
rotationEmpty:off|random|order
rotationEndGame:off|random|order
welcomeMsg:Hi %u, welcome! Press Ready, then Start.

{hostingPresets.conf}
[default]
battleName:$settings->{owner}'s room

{BarAutoUpdate.conf}
mapInventoryUrl:
mapListsUrl:
END
    close $handle or die "cannot write the SPADS answers: $!\n";
    return;
}

# Applies what may change between starts: the key and the internet address (IPv4) of this server.
sub configure($self, $settings, $public_address) {
    for my $file (qw(FriendsOnly.pm GeneratedMaps.pm)) {
        copy(catfile($self->{plugins}, $file), catfile($self->{folder}, 'var', 'plugins', $file)) or die "cannot install $file: $!\n";
    }
    $self->change_plugin_setting('FriendsOnly', friendsKey => $settings->{friends_key});
    $self->change_plugin_setting('GeneratedMaps', mapsFile => $self->maps_file);
    # Without an address, SPADS tries to find it, which fails in some networks.
    $self->change_plugin_setting('LanServer', wanAddress => $public_address // '');
    return;
}

sub change_plugin_setting($self, $plugin, $name, $value) {
    my $file = catfile($self->{folder}, 'etc', "$plugin.conf");
    my $source = -f $file ? $file : catfile($self->{plugins}, "$plugin.conf");
    open my $old, '<', $source or die "cannot read $source: $!\n";
    my @lines = map { s/^\Q$name\E:.*/$name:$value/r } <$old>;
    close $old;
    open my $new, '>', $file or die "cannot write $file: $!\n";
    print {$new} @lines;
    close $new or die "cannot write $file: $!\n";
    chmod 0600, $file;
    return;
}

# SPADS replaces its own process when it updates, so it is watched by its port and not by its process
# number. It does not accept connections while it loads maps, but it keeps the port.
sub is_running($self) {
    # On Linux, ports stay blocked for a minute after use without ReuseAddr. On Windows, it would share them.
    return !IO::Socket::INET->new(LocalPort => LOBBY_PORT, Proto => 'tcp', Listen => 1, ReuseAddr => !IS_WINDOWS);
}

sub start($self) {
    my @command = ($^X, 'spads.pl', 'etc/spads.conf');
    if (IS_WINDOWS) {
        $self->in_folder(sub { system 1, @command });
        return;
    }
    my $process = fork // die "cannot start SPADS: $!\n";
    return if $process;
    chdir $self->{folder} or die "cannot open $self->{folder}: $!\n";
    exec @command or die "cannot start SPADS: $!\n";
}

sub run_in_folder($self, @command) { return $self->in_folder(sub { system @command }) }

sub in_folder($self, $action) {
    chdir $self->{folder} or die "cannot open $self->{folder}: $!\n";
    my $result = $action->();
    chdir $self->{root} or die "cannot open $self->{root}: $!\n";
    return $result;
}

1;
